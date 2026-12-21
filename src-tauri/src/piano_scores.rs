use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_STORED_SCORES: usize = 200;
const MAX_JSON_SCORE_BYTES: usize = 512 * 1024;
const MAX_MIDI_RAW_BYTES: usize = 1024 * 1024;

static LOCAL_ID_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

static PIANO_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn piano_lock() -> &'static Mutex<()> {
    PIANO_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn piano_scores_path() -> PathBuf {
    crate::config::app_data_dir().join("piano_scores.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPianoScore {
    pub id: String,
    pub title: String,
    pub composer: String,
    /// `"json"` (kurocat-piano-v2 / v1 JSON string) or `"midi"` (Standard MIDI File base64).
    pub kind: String,
    pub payload: String,
    pub created_at: u64,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PianoScoreStore {
    #[serde(default)]
    pub scores: Vec<StoredPianoScore>,
    #[serde(default)]
    pub play_request_id: Option<String>,
    #[serde(default)]
    pub play_request_nonce: u64,
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::config::write_file_safely(path, bytes)
        .map_err(|e| format!("Failed to write piano_scores.json: {e}"))
}

fn load_store_unlocked() -> PianoScoreStore {
    let path = piano_scores_path();
    let Ok(raw) = fs::read_to_string(&path) else {
        return PianoScoreStore::default();
    };
    serde_json::from_str::<PianoScoreStore>(&raw).unwrap_or_default()
}

fn save_store_unlocked(store: &PianoScoreStore) -> Result<(), String> {
    let bytes =
        serde_json::to_vec_pretty(store).map_err(|e| format!("Failed to serialize piano scores: {e}"))?;
    write_atomic(&piano_scores_path(), &bytes)
}

pub fn load_piano_score_store() -> PianoScoreStore {
    let _guard = piano_lock().lock();
    load_store_unlocked()
}

pub fn delete_piano_score(id: &str) -> Result<PianoScoreStore, String> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err("Missing song id".to_string());
    }
    let _guard = piano_lock()
        .lock()
        .map_err(|_| "Piano lock poisoned".to_string())?;
    let mut store = load_store_unlocked();
    let before = store.scores.len();
    store.scores.retain(|s| s.id != clean);
    if store.scores.len() == before {
        return Err(format!("Piano song '{}' not found", clean));
    }
    if store.play_request_id.as_deref() == Some(clean) {
        store.play_request_id = None;
    }
    save_store_unlocked(&store)?;
    Ok(store)
}

fn encode_base64_std(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((data.len() + 2) / 3) * 4);
    let mut i = 0;
    while i < data.len() {
        let b0 = data[i] as u32;
        let b1 = if i + 1 < data.len() { data[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < data.len() { data[i + 2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < data.len() {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < data.len() {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn decode_base64_std(input: &str) -> Result<Vec<u8>, String> {
    let mut vals: Vec<u8> = Vec::with_capacity(input.len());
    let mut pad = 0usize;
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' => vals.push(b - b'A'),
            b'a'..=b'z' => vals.push(b - b'a' + 26),
            b'0'..=b'9' => vals.push(b - b'0' + 52),
            b'+' => vals.push(62),
            b'/' => vals.push(63),
            b'=' => {
                vals.push(0);
                pad += 1;
            }
            b' ' | b'\n' | b'\r' | b'\t' => {}
            _ => return Err("Invalid Base64 character in midiBase64".to_string()),
        }
    }
    if vals.len() < 4 || vals.len() % 4 != 0 {
        return Err("Invalid Base64 length in midiBase64".to_string());
    }
    let mut out = Vec::with_capacity((vals.len() / 4) * 3);
    for chunk in vals.chunks_exact(4) {
        let n = ((chunk[0] as u32) << 18)
            | ((chunk[1] as u32) << 12)
            | ((chunk[2] as u32) << 6)
            | (chunk[3] as u32);
        out.push(((n >> 16) & 0xFF) as u8);
        out.push(((n >> 8) & 0xFF) as u8);
        out.push((n & 0xFF) as u8);
    }
    if pad > 2 || pad > out.len() {
        return Err("Invalid Base64 padding in midiBase64".to_string());
    }
    out.truncate(out.len() - pad);
    Ok(out)
}

fn now_unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn title_slug(title: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in title.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if ch.is_alphanumeric() {
            // Preserve CJK, Japanese Kana, Korean Hangul, accented Latin, etc.
            for lower in ch.to_lowercase() {
                slug.push(lower);
            }
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
        if slug.chars().count() >= 24 {
            break;
        }
    }
    slug.trim_matches('-').to_string()
}

fn sanitize_score_id(title: &str) -> String {
    let clean = title_slug(title);
    if clean.is_empty() {
        let seq = LOCAL_ID_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        format!("mcp-song-{:x}-{seq}", now_unix_millis() & 0xFFFF_FFFF)
    } else {
        format!("mcp-{clean}")
    }
}

fn allocate_unique_local_score_id(
    store: &PianoScoreStore,
    title: &str,
    preferred_id: Option<&str>,
) -> String {
    if let Some(raw_id) = preferred_id {
        let trimmed = raw_id.trim();
        if !trimmed.is_empty() && trimmed.chars().count() <= 80 {
            return trimmed.to_string();
        }
    }
    let slug = title_slug(title);
    let base = if slug.is_empty() {
        "song".to_string()
    } else {
        slug
    };
    let ts_hex = format!("{:x}", now_unix_millis() & 0xFFFF_FFFF);
    for _ in 0..64 {
        let seq = LOCAL_ID_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let candidate = format!("local-{base}-{ts_hex}-{seq:x}");
        if !store.scores.iter().any(|s| s.id == candidate) {
            return candidate;
        }
    }
    format!("local-{base}-{ts_hex}-{}", store.scores.len() + 1)
}

fn resolve_mcp_score_id(store: &PianoScoreStore, base_id: &str, final_title: &str) -> String {
    let norm_new = final_title.trim().to_lowercase();
    if let Some(existing) = store.scores.iter().find(|s| s.id == base_id) {
        // Only overwrite in-place when MCP intentionally re-teaches the exact same song title.
        // Never overwrite a user's local imported song or a different song with a colliding slug prefix!
        if existing.source == "mcp" && existing.title.trim().to_lowercase() == norm_new {
            return base_id.to_string();
        }
    } else {
        return base_id.to_string();
    }
    for idx in 2..=999 {
        let cand = format!("{base_id}-{idx}");
        match store.scores.iter().find(|s| s.id == cand) {
            None => return cand,
            Some(existing)
                if existing.source == "mcp"
                    && existing.title.trim().to_lowercase() == norm_new =>
            {
                return cand;
            }
            _ => continue,
        }
    }
    let seq = LOCAL_ID_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{base_id}-{seq:x}")
}

fn extract_json_from_text(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            if end > start {
                return &trimmed[start..=end];
            }
        }
    }
    trimmed
}

fn strip_score_file_extension(raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    for ext in [".kcscore.json", ".midi", ".mid", ".json"] {
        if lower.ends_with(ext) && trimmed.len() > ext.len() {
            return trimmed[..trimmed.len() - ext.len()].trim().to_string();
        }
    }
    trimmed.to_string()
}

pub fn learn_piano_song_from_mcp(args: &Value) -> Result<(StoredPianoScore, usize, bool), String> {
    let play_now = args
        .get("playNow")
        .or_else(|| args.get("play_now"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let title_override = args
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| strip_score_file_extension(s).chars().take(48).collect::<String>())
        .filter(|s| !s.is_empty());

    let composer_override = args
        .get("composer")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().chars().take(64).collect::<String>())
        .filter(|s| !s.is_empty());

    let score_json_arg = args.get("scoreJson").or_else(|| args.get("score_json"));
    let midi_b64_arg = args
        .get("midiBase64")
        .or_else(|| args.get("midi_base64"))
        .and_then(|v| v.as_str());
    let midi_path_arg = args
        .get("midiPath")
        .or_else(|| args.get("midi_path"))
        .and_then(|v| v.as_str());

    let (kind, payload, derived_title, derived_composer) = if let Some(sj) = score_json_arg {
        let parsed_val: Value = if let Some(s) = sj.as_str() {
            let sliced = extract_json_from_text(s);
            if sliced.len() > MAX_JSON_SCORE_BYTES {
                return Err("scoreJson exceeds 256 KB limit".to_string());
            }
            serde_json::from_str(sliced)
                .map_err(|e| format!("Invalid scoreJson string: {e}"))?
        } else if sj.is_object() {
            sj.clone()
        } else {
            return Err("scoreJson must be a JSON object or JSON string".to_string());
        };

        let Some(obj) = parsed_val.as_object() else {
            return Err("scoreJson must be a JSON object".to_string());
        };
        let has_bars = obj
            .get("bars")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        let has_steps = obj
            .get("steps")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        if !has_bars && !has_steps {
            return Err(
                "scoreJson must contain non-empty 'bars' (kurocat-piano-v2) or 'steps' (v1)"
                    .to_string(),
            );
        }

        let mut normalized = parsed_val;
        if let Some(t) = &title_override {
            if let Some(m) = normalized.as_object_mut() {
                m.insert("title".to_string(), Value::String(t.clone()));
            }
        }
        if let Some(c) = &composer_override {
            if let Some(m) = normalized.as_object_mut() {
                m.insert("composer".to_string(), Value::String(c.clone()));
            }
        }
        let serialized = serde_json::to_string(&normalized)
            .map_err(|e| format!("Failed to serialize scoreJson: {e}"))?;
        if serialized.len() > MAX_JSON_SCORE_BYTES {
            return Err("scoreJson exceeds 256 KB limit".to_string());
        }
        let t = normalized
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("AI 教猫钢琴曲")
            .trim()
            .chars()
            .take(48)
            .collect::<String>();
        let c = normalized
            .get("composer")
            .and_then(|v| v.as_str())
            .unwrap_or("AI · MCP 直推")
            .trim()
            .chars()
            .take(64)
            .collect::<String>();
        ("json".to_string(), serialized, t, c)
    } else if let Some(b64_raw) = midi_b64_arg {
        let stripped = b64_raw
            .trim()
            .strip_prefix("data:audio/midi;base64,")
            .or_else(|| b64_raw.trim().strip_prefix("data:audio/mid;base64,"))
            .unwrap_or(b64_raw.trim());
        let bytes = decode_base64_std(stripped)?;
        if bytes.len() < 14 || bytes.len() > MAX_MIDI_RAW_BYTES {
            return Err("MIDI payload size must be between 14 bytes and 1 MB".to_string());
        }
        if &bytes[..4] != b"MThd" {
            return Err("Invalid MIDI file: missing 'MThd' header".to_string());
        }
        let t = title_override
            .clone()
            .unwrap_or_else(|| "AI 推送 MIDI 钢琴曲".to_string());
        let c = composer_override
            .clone()
            .unwrap_or_else(|| "AI · MCP MIDI".to_string());
        ("midi".to_string(), encode_base64_std(&bytes), t, c)
    } else if let Some(raw_path) = midi_path_arg {
        let p = PathBuf::from(raw_path.trim());
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "mid" && ext != "midi" {
            return Err("midiPath must point to a .mid or .midi file".to_string());
        }
        let meta = fs::metadata(&p).map_err(|_| "MIDI file not found or unreadable".to_string())?;
        if !meta.is_file() || meta.len() < 14 || meta.len() > MAX_MIDI_RAW_BYTES as u64 {
            return Err("MIDI file size must be between 14 bytes and 1 MB".to_string());
        }
        let bytes = fs::read(&p).map_err(|_| "Failed to read MIDI file".to_string())?;
        if bytes.len() < 14 || &bytes[..4] != b"MThd" {
            return Err("File is not a valid Standard MIDI File (missing MThd header)".to_string());
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("导入 MIDI")
            .trim()
            .chars()
            .take(48)
            .collect::<String>();
        let t = title_override.clone().unwrap_or(stem);
        let c = composer_override
            .clone()
            .unwrap_or_else(|| "AI · MCP MIDI".to_string());
        ("midi".to_string(), encode_base64_std(&bytes), t, c)
    } else {
        return Err(
            "Provide one of 'scoreJson' (kurocat-piano-v2/v1), 'midiBase64', or 'midiPath' (.mid)"
                .to_string(),
        );
    };

    let final_title = strip_score_file_extension(&title_override.unwrap_or(derived_title));
    let final_composer = composer_override.unwrap_or(derived_composer);
    let base_score_id = sanitize_score_id(&final_title);

    let _guard = piano_lock()
        .lock()
        .map_err(|_| "Piano lock poisoned".to_string())?;
    let mut store = load_store_unlocked();
    let score_id = resolve_mcp_score_id(&store, &base_score_id, &final_title);
    let entry = StoredPianoScore {
        id: score_id.clone(),
        title: final_title,
        composer: final_composer,
        kind,
        payload,
        created_at: now_unix_secs(),
        source: "mcp".to_string(),
    };
    store.scores.retain(|s| s.id != score_id);
    store.scores.insert(0, entry.clone());
    if store.scores.len() > MAX_STORED_SCORES {
        store.scores.truncate(MAX_STORED_SCORES);
    }
    if play_now {
        store.play_request_id = Some(score_id);
        store.play_request_nonce = store.play_request_nonce.saturating_add(1).max(1);
    }
    save_store_unlocked(&store)?;
    Ok((entry, store.scores.len(), play_now))
}

/// Persist a user-imported local piano score (MIDI `.mid` Base64 or JSON score) into disk-backed
/// `piano_scores.json`, bypassing WebView2's 5 MB `localStorage` quota and eliminating 12-song
/// truncation or accidental ID overwrite collisions.
pub fn save_local_piano_score(
    id: Option<String>,
    title: String,
    composer: String,
    kind: String,
    payload: String,
    source: Option<String>,
) -> Result<(StoredPianoScore, PianoScoreStore), String> {
    let clean_kind = kind.trim().to_ascii_lowercase();
    let normalized_payload = if clean_kind == "midi" {
        let stripped = payload
            .trim()
            .strip_prefix("data:audio/midi;base64,")
            .or_else(|| payload.trim().strip_prefix("data:audio/mid;base64,"))
            .unwrap_or(payload.trim());
        let bytes = decode_base64_std(stripped)?;
        if bytes.len() < 14 || bytes.len() > MAX_MIDI_RAW_BYTES {
            return Err("MIDI file size must be between 14 bytes and 1 MB".to_string());
        }
        if &bytes[..4] != b"MThd" {
            return Err("Invalid MIDI file: missing 'MThd' header".to_string());
        }
        encode_base64_std(&bytes)
    } else if clean_kind == "json" {
        let sliced = extract_json_from_text(&payload);
        if sliced.len() > MAX_JSON_SCORE_BYTES {
            return Err("Score JSON exceeds 512 KB limit".to_string());
        }
        let parsed: Value = serde_json::from_str(sliced)
            .map_err(|e| format!("Invalid score JSON: {e}"))?;
        let Some(obj) = parsed.as_object() else {
            return Err("Score JSON must be a JSON object".to_string());
        };
        let has_bars = obj
            .get("bars")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        let has_steps = obj
            .get("steps")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        if !has_bars && !has_steps {
            return Err("Score JSON must contain non-empty 'bars' or 'steps'".to_string());
        }
        serde_json::to_string(&parsed).map_err(|e| format!("Failed to serialize score JSON: {e}"))?
    } else {
        return Err("Unsupported piano score kind (expected 'midi' or 'json')".to_string());
    };

    let clean_title: String = strip_score_file_extension(&title)
        .chars()
        .take(48)
        .collect();
    let final_title = if clean_title.is_empty() {
        "本地导入曲谱".to_string()
    } else {
        clean_title
    };
    let final_composer: String = composer.trim().chars().take(64).collect();
    let final_source = match source.as_deref().map(|s| s.trim()) {
        Some("mcp") => "mcp".to_string(),
        _ => "local".to_string(),
    };

    let _guard = piano_lock()
        .lock()
        .map_err(|_| "Piano lock poisoned".to_string())?;
    let mut store = load_store_unlocked();

    // If caller supplied an explicit id (e.g. migrating legacy localStorage or saving a friend's co-op song)
    // and that exact id already exists on disk, return it without overwriting or duplicating!
    if let Some(ref req_id) = id {
        let trimmed = req_id.trim();
        if !trimmed.is_empty() {
            if let Some(existing) = store.scores.iter().find(|s| s.id == trimmed).cloned() {
                return Ok((existing, store));
            }
        }
    }

    let score_id = allocate_unique_local_score_id(&store, &final_title, id.as_deref());
    let entry = StoredPianoScore {
        id: score_id,
        title: final_title,
        composer: final_composer,
        kind: clean_kind,
        payload: normalized_payload,
        created_at: now_unix_secs(),
        source: final_source,
    };

    store.scores.insert(0, entry.clone());
    if store.scores.len() > MAX_STORED_SCORES {
        store.scores.truncate(MAX_STORED_SCORES);
    }
    save_store_unlocked(&store)?;
    Ok((entry, store))
}

pub fn piano_score_schema_guide() -> Value {
    json!({
        "summary": "Teach the live KuroCat desktop pet new piano songs via learn_piano_song. For existing famous songs, ONLY use Path A (a real Standard MIDI .mid file); do NOT silently push a memory-fabricated v2 JSON if no free .mid is found. Path B (kurocat-piano-v2 JSON) is for original compositions or when the user explicitly asks for an AI arrangement.",
        "httpDirectHint": "POST http://127.0.0.1:27420/mcp accepts stateless JSON-RPC 2.0 tools/call directly (no repeated initialize/tools/list handshake required).",
        "priorityRule": "Existing/famous songs => Path A (real .mid) ONLY. If no free .mid is found, report the link (e.g. MidiShow/MuseScore) so the user can drag the .mid into Piano Hall rather than pushing an out-of-tune fabricated JSON.",
        "rhythmAdaptation": "All songs pushed via learn_piano_song (both .mid with multi-tempo 0x51 maps and kurocat-piano-v2 JSON) automatically compile into 2K/4K/6K Rhythm Mode charts across 4 difficulties with ~65s phrase-aligned highlight slicing and 9:16 Result Posters — no extra rhythm chart fields are needed.",
        "pathA_realMidi": {
            "when": "Mandatory for existing pop/classical/anime songs (strict <=8s per-request timeout, <=60s total budget).",
            "how": [
                "Prefer https://api.github.com with a User-Agent header (no token needed, Contents API returns Base64 directly; avoid raw.githubusercontent.com which often resets connections and avoid web search site:github.com).",
                "Chinese pop songs: query open academic dataset POP909 directly: GET https://api.github.com/repos/music-x-lab/POP909-Dataset/contents/POP909/index.xlsx -> base64-decode (zip/xlsx) to find song_id -> GET .../contents/POP909/{id}/{id}.mid -> pass its base64 content directly to learn_piano_song(midiBase64=..., title=..., composer=..., playNow=true).",
                "Classical piano pieces: query open classical corpus GET https://api.github.com/repos/cheriell/ClassicalPianoMIDI-dataset/git/trees/HEAD?recursive=1 (337 pieces) -> fetch .../contents/{path} Base64, or check fast no-login sites like mfiles.co.uk.",
                "Other songs: search open MIDI repos via https://api.github.com/search/repositories?q=<query>+piano+midi&sort=stars&per_page=8 -> fetch /git/trees/HEAD?recursive=1 -> fetch .../contents/{path} Base64, or check bitmidi.com.",
                "Always verify decoded bytes start with 'MThd' and length > 500 bytes before calling learn_piano_song(midiBase64=... or midiPath=..., title='Clean Song Title', composer='Artist or Composer', playNow=true). Keep title and composer clean (no '.mid', 'POP909 #xxx', or '原版钢琴 MIDI' suffixes) because they print directly on the 9:16 Rhythm Result Poster."
            ]
        },
        "antiPatterns": [
            "NEVER stall on slow/broken/captcha sites: skip piano-midi.de (broken SSL), NEVER crawl Wayback Machine or IMSLP anti-bot pages, and NEVER open a browser waiting for the user to solve image captchas. Fail fast (>8s timeout or 403/captcha -> skip immediately, stop within 60s).",
            "NEVER silently fall back to hand-writing a memory-guessed kurocat-piano-v2 JSON for a famous song when .mid download returns 403 — stop and provide the download page link so the user can drag the .mid into Piano Hall.",
            "NEVER download guitar tab JPGs or low-res sheet/jianpu images and crop/OCR them note-by-note.",
            "NEVER kill or restart the KuroCat process (e.g. Stop-Process / kill); if port 27420 is unreachable, simply ask the user to open KuroCat."
        ],
        "pathB_v2Json": {
            "when": "ONLY for original AI compositions / ambient pieces, or when the user explicitly confirms they want a simplified AI sketch.",
            "format": "kurocat-piano-v2",
            "styles": ["waltz", "ballad", "arpeggio", "pop", "musicbox"],
            "timeSigs": ["4/4", "3/4", "3/8"],
            "dynamics": ["pp", "p", "mp", "mf", "f"],
            "example": {
                "format": "kurocat-piano-v2",
                "title": "窗台月色华尔兹",
                "composer": "KuroCat AI 编曲",
                "bpm": 112,
                "timeSig": "3/4",
                "keySignature": "Db Major",
                "style": "waltz",
                "bars": [
                    { "chord": "Gbmaj7", "dyn": "p", "mel": [["Eb5", 0.5], ["F5", 0.5], ["Eb5", 0.5], ["F5", 0.5], ["Eb5", 0.5], ["F5", 0.5]] },
                    { "chord": "Gbmaj7", "mel": [["Ab5", 2], ["F5", 1]] },
                    { "chord": "Fm7", "mel": [["Eb5", 1.5], ["F5", 0.5], ["Eb5", 1]] },
                    { "chord": "Ebm7", "chords": ["Ebm7", "Ab7"], "mel": [["Db5", 1.5], ["C5", 1.5]] },
                    { "chord": "Dbmaj7", "dyn": "pp", "rit": 1.15, "bliss": true, "mel": [["Db5", 3]] }
                ]
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_score(id: &str, title: &str, source: &str) -> StoredPianoScore {
        StoredPianoScore {
            id: id.to_string(),
            title: title.to_string(),
            composer: "Test".to_string(),
            kind: "json".to_string(),
            payload: r#"{"steps":[{"t":1,"r":["C5"]}]}"#.to_string(),
            created_at: 1,
            source: source.to_string(),
        }
    }

    #[test]
    fn test_local_ids_never_collide_on_identical_titles_and_capacity_exceeds_12() {
        let mut store = PianoScoreStore::default();
        for i in 0..25 {
            let id = allocate_unique_local_score_id(&store, "晴天", None);
            assert!(
                !store.scores.iter().any(|s| s.id == id),
                "duplicate local id generated on iteration {i}: {id}"
            );
            store.scores.insert(0, sample_score(&id, "晴天", "local"));
        }
        assert_eq!(store.scores.len(), 25);
        assert!(MAX_STORED_SCORES >= 200);
    }

    #[test]
    fn test_mcp_id_disambiguates_prefix_collisions_and_protects_local_scores() {
        let mut store = PianoScoreStore::default();
        let long_a = "周杰伦最伟大的作品音乐会钢琴独奏完整原版第一乐章前奏版";
        let long_b = "周杰伦最伟大的作品音乐会钢琴独奏完整原版第一乐章尾声版";
        let base_a = sanitize_score_id(long_a);
        let base_b = sanitize_score_id(long_b);
        assert_eq!(base_a, base_b, "24-char prefix should match for this test");

        // Store song A via MCP
        let id_a = resolve_mcp_score_id(&store, &base_a, long_a);
        store.scores.insert(0, sample_score(&id_a, long_a, "mcp"));

        // Different song B sharing the same 24-char prefix MUST NOT overwrite song A!
        let id_b = resolve_mcp_score_id(&store, &base_b, long_b);
        assert_ne!(id_a, id_b);
        store.scores.insert(0, sample_score(&id_b, long_b, "mcp"));

        // Re-teaching exact same title A via MCP updates A in-place cleanly
        let id_a_retry = resolve_mcp_score_id(&store, &base_a, long_a);
        assert_eq!(id_a_retry, id_a);

        // Japanese/Korean titles preserve non-empty slugs cleanly
        let jp_id = sanitize_score_id("夜に駆ける");
        assert!(jp_id.contains("夜に駆ける"));
        let kr_id = sanitize_score_id("밤양갱");
        assert!(kr_id.contains("밤양갱"));

        // MCP must never overwrite a local-source song even if ID matches
        let mut local_store = PianoScoreStore::default();
        let base = sanitize_score_id("晴天");
        local_store.scores.push(sample_score(&base, "晴天", "local"));
        let mcp_id = resolve_mcp_score_id(&local_store, &base, "晴天");
        assert_ne!(mcp_id, base);
    }
}
