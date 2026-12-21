//! Local-only Visit Chat History ("串门聊天记录") for KuroCat.
//!
//! Privacy & Architecture guarantees:
//! - 100% local on-device storage (`app_data_dir()/visit_chat_history.json`).
//! - Zero server-side chat logging or sync; nothing here ever touches the network.
//! - Rolling caps: max `MAX_RECORDS_PER_PEER` messages per friend, max `MAX_STORED_PEERS`
//!   friends, and automatic `MAX_RETENTION_DAYS`-day expiration.
//! - Supports instant "ephemeral / burn-after-reading" toggle (`enabled = false`) and
//!   single-friend or full history clearing.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_RECORDS_PER_PEER: usize = 200;
pub const MAX_STORED_PEERS: usize = 80;
pub const MAX_RETENTION_DAYS: u64 = 30;
pub const MAX_RETENTION_MS: u64 = MAX_RETENTION_DAYS * 24 * 60 * 60 * 1000;
pub const CHAT_HISTORY_UPDATED_EVENT: &str = "kuro-visit-chat-history-updated";

const MAX_TEXT_CHARS: usize = 80;
const MAX_NICK_CHARS: usize = 32;
const MAX_GIFT_CHARS: usize = 8;
const MAX_ID_CHARS: usize = 48;

static CHAT_HISTORY_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static RECORD_ID_SEQ: AtomicU32 = AtomicU32::new(0);

fn store_lock() -> &'static Mutex<()> {
    CHAT_HISTORY_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn store_path() -> PathBuf {
    crate::config::app_data_dir().join("visit_chat_history.json")
}

fn default_true() -> bool {
    true
}

fn default_version() -> u8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct VisitChatRecord {
    pub id: String,
    /// `"self"` or `"peer"`
    pub dir: String,
    /// `"bubble"` or `"note"`
    pub kind: String,
    pub text: String,
    pub ts: u64,
    pub sender_nick: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gift: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct VisitChatHistoryStore {
    #[serde(default = "default_version")]
    version: u8,
    #[serde(default = "default_true")]
    enabled: bool,
    peers: HashMap<String, Vec<VisitChatRecord>>,
}

impl Default for VisitChatHistoryStore {
    fn default() -> Self {
        Self {
            version: 1,
            enabled: true,
            peers: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisitChatHistoryListResult {
    pub enabled: bool,
    pub records: Vec<VisitChatRecord>,
    pub peer_counts: HashMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisitChatHistoryUpdatedEvent {
    pub peer_uid: Option<String>,
    pub enabled: bool,
}

fn clamp_str(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn normalize_peer_uid(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() < 3 || trimmed.len() > 32 {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("demo")
        || trimmed.eq_ignore_ascii_case("anon")
        || trimmed.eq_ignore_ascii_case("anonymous")
        || trimmed.eq_ignore_ascii_case("stranger")
    {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn sanitize_record(mut rec: VisitChatRecord, now_ms: u64) -> Option<VisitChatRecord> {
    let text = clamp_str(rec.text.trim(), MAX_TEXT_CHARS);
    if text.is_empty() {
        return None;
    }
    rec.text = text;
    rec.dir = if rec.dir == "self" {
        "self".to_string()
    } else {
        "peer".to_string()
    };
    rec.kind = if rec.kind == "note" {
        "note".to_string()
    } else {
        "bubble".to_string()
    };
    rec.sender_nick = clamp_str(rec.sender_nick.trim(), MAX_NICK_CHARS);
    rec.gift = rec
        .gift
        .as_deref()
        .map(|g| clamp_str(g.trim(), MAX_GIFT_CHARS))
        .filter(|g| !g.is_empty());
    if rec.ts == 0 {
        rec.ts = now_ms;
    }
    let clean_id = clamp_str(rec.id.trim(), MAX_ID_CHARS);
    rec.id = if clean_id.is_empty() {
        let seq = RECORD_ID_SEQ.fetch_add(1, Ordering::Relaxed) % 10_000;
        format!("vc-{now_ms}-{seq}")
    } else {
        clean_id
    };
    Some(rec)
}

fn prune_store(store: &mut VisitChatHistoryStore, now_ms: u64) {
    let cutoff = now_ms.saturating_sub(MAX_RETENTION_MS);

    store.peers.retain(|uid, recs| {
        if normalize_peer_uid(uid).is_none() {
            return false;
        }
        if cutoff > 0 {
            recs.retain(|r| r.ts >= cutoff);
        }
        if recs.len() > MAX_RECORDS_PER_PEER {
            let excess = recs.len() - MAX_RECORDS_PER_PEER;
            recs.drain(0..excess);
        }
        !recs.is_empty()
    });

    if store.peers.len() > MAX_STORED_PEERS {
        let mut peer_recency: Vec<(String, u64)> = store
            .peers
            .iter()
            .map(|(uid, recs)| {
                let latest = recs.iter().map(|r| r.ts).max().unwrap_or(0);
                (uid.clone(), latest)
            })
            .collect();
        peer_recency.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (evict_uid, _) in peer_recency.into_iter().skip(MAX_STORED_PEERS) {
            store.peers.remove(&evict_uid);
        }
    }
}

fn load_unlocked(path: &Path) -> VisitChatHistoryStore {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<VisitChatHistoryStore>(&raw).ok())
        .unwrap_or_default()
}

fn save_unlocked(path: &Path, store: &VisitChatHistoryStore) -> Result<(), String> {
    let bytes = serde_json::to_vec(store)
        .map_err(|e| format!("Failed to serialize visit chat history: {e}"))?;
    crate::config::write_file_safely(path, &bytes)
        .map_err(|e| format!("Failed to write visit chat history: {e}"))
}

fn list_history_at(path: &Path, peer_uid: Option<&str>, now_ms: u64) -> VisitChatHistoryListResult {
    let mut store = load_unlocked(path);
    prune_store(&mut store, now_ms);
    let peer_counts: HashMap<String, usize> = store
        .peers
        .iter()
        .map(|(uid, recs)| (uid.clone(), recs.len()))
        .collect();
    let records = peer_uid
        .and_then(normalize_peer_uid)
        .and_then(|uid| store.peers.get(&uid).cloned())
        .unwrap_or_default();
    VisitChatHistoryListResult {
        enabled: store.enabled,
        records,
        peer_counts,
    }
}

fn append_record_at(
    path: &Path,
    peer_uid: &str,
    record: VisitChatRecord,
    now_ms: u64,
) -> Result<(Option<VisitChatRecord>, bool), String> {
    let Some(uid) = normalize_peer_uid(peer_uid) else {
        return Ok((None, load_unlocked(path).enabled));
    };
    let mut store = load_unlocked(path);
    if !store.enabled {
        return Ok((None, false));
    }
    let Some(clean) = sanitize_record(record, now_ms) else {
        return Ok((None, true));
    };
    let entry = store.peers.entry(uid).or_default();
    if let Some(existing) = entry.iter().find(|r| r.id == clean.id).cloned() {
        return Ok((Some(existing), true));
    }
    entry.push(clean.clone());
    prune_store(&mut store, now_ms);
    save_unlocked(path, &store)?;
    Ok((Some(clean), true))
}

fn append_batch_at(
    path: &Path,
    peer_uid: &str,
    records: Vec<VisitChatRecord>,
    now_ms: u64,
) -> Result<(usize, bool), String> {
    let Some(uid) = normalize_peer_uid(peer_uid) else {
        return Ok((0, load_unlocked(path).enabled));
    };
    let mut store = load_unlocked(path);
    if !store.enabled {
        return Ok((0, false));
    }
    if records.is_empty() {
        return Ok((0, true));
    }
    let entry = store.peers.entry(uid).or_default();
    let mut added = 0usize;
    for rec in records {
        let Some(clean) = sanitize_record(rec, now_ms) else {
            continue;
        };
        if entry.iter().any(|existing| existing.id == clean.id) {
            continue;
        }
        entry.push(clean);
        added += 1;
    }
    if added > 0 {
        prune_store(&mut store, now_ms);
        save_unlocked(path, &store)?;
    }
    Ok((added, true))
}

fn update_record_text_at(
    path: &Path,
    peer_uid: &str,
    record_id: &str,
    new_text: &str,
    now_ms: u64,
) -> Result<(bool, bool), String> {
    let Some(uid) = normalize_peer_uid(peer_uid) else {
        return Ok((false, load_unlocked(path).enabled));
    };
    let clean_text = clamp_str(new_text.trim(), MAX_TEXT_CHARS);
    if clean_text.is_empty() || record_id.trim().is_empty() {
        return Ok((false, load_unlocked(path).enabled));
    }
    let mut store = load_unlocked(path);
    let enabled = store.enabled;
    let Some(recs) = store.peers.get_mut(&uid) else {
        return Ok((false, enabled));
    };
    let Some(target) = recs.iter_mut().rev().find(|r| r.id == record_id) else {
        return Ok((false, enabled));
    };
    if target.text == clean_text {
        return Ok((false, enabled));
    }
    target.text = clean_text;
    prune_store(&mut store, now_ms);
    save_unlocked(path, &store)?;
    Ok((true, enabled))
}

fn clear_history_at(path: &Path, peer_uid: Option<&str>) -> Result<bool, String> {
    let mut store = load_unlocked(path);
    match peer_uid {
        Some(raw) => {
            if let Some(uid) = normalize_peer_uid(raw) {
                store.peers.remove(&uid);
            }
        }
        None => {
            store.peers.clear();
        }
    }
    save_unlocked(path, &store)?;
    Ok(store.enabled)
}

fn set_enabled_at(path: &Path, enabled: bool) -> Result<bool, String> {
    let mut store = load_unlocked(path);
    store.enabled = enabled;
    save_unlocked(path, &store)?;
    Ok(store.enabled)
}

pub fn list_history(peer_uid: Option<&str>) -> VisitChatHistoryListResult {
    let Ok(_guard) = store_lock().lock() else {
        return VisitChatHistoryListResult {
            enabled: true,
            records: Vec::new(),
            peer_counts: HashMap::new(),
        };
    };
    list_history_at(&store_path(), peer_uid, now_unix_ms())
}

pub fn append_record(
    peer_uid: &str,
    record: VisitChatRecord,
) -> Result<(Option<VisitChatRecord>, bool), String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "visit chat history lock poisoned".to_string())?;
    append_record_at(&store_path(), peer_uid, record, now_unix_ms())
}

pub fn append_batch(peer_uid: &str, records: Vec<VisitChatRecord>) -> Result<(usize, bool), String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "visit chat history lock poisoned".to_string())?;
    append_batch_at(&store_path(), peer_uid, records, now_unix_ms())
}

pub fn update_record_text(
    peer_uid: &str,
    record_id: &str,
    new_text: &str,
) -> Result<(bool, bool), String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "visit chat history lock poisoned".to_string())?;
    update_record_text_at(&store_path(), peer_uid, record_id, new_text, now_unix_ms())
}

pub fn clear_history(peer_uid: Option<&str>) -> Result<bool, String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "visit chat history lock poisoned".to_string())?;
    clear_history_at(&store_path(), peer_uid)
}

pub fn set_enabled(enabled: bool) -> Result<bool, String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "visit chat history lock poisoned".to_string())?;
    set_enabled_at(&store_path(), enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kurocat_visit_chat_test_{}_{}_{}",
            tag,
            std::process::id(),
            now_unix_ms()
        ));
        let _ = fs::create_dir_all(&dir);
        dir.join("visit_chat_history.json")
    }

    fn make_rec(id: &str, dir: &str, text: &str, ts: u64) -> VisitChatRecord {
        VisitChatRecord {
            id: id.into(),
            dir: dir.into(),
            kind: "bubble".into(),
            text: text.into(),
            ts,
            sender_nick: "大橘".into(),
            gift: None,
        }
    }

    #[test]
    fn append_list_and_rolling_200_cap() {
        let path = temp_store_path("cap");
        let base_ts = 1_800_000_000_000u64;
        for i in 0..215u64 {
            let rec = make_rec(&format!("m-{i}"), "peer", &format!("msg {i}"), base_ts + i * 1000);
            let (saved, enabled) = append_record_at(&path, "KC-ABCD-1234", rec, base_ts + i * 1000).unwrap();
            assert!(enabled);
            assert!(saved.is_some());
        }
        let res = list_history_at(&path, Some("KC-ABCD-1234"), base_ts + 220_000);
        assert!(res.enabled);
        assert_eq!(res.records.len(), MAX_RECORDS_PER_PEER);
        assert_eq!(res.records.first().unwrap().id, "m-15");
        assert_eq!(res.records.last().unwrap().id, "m-214");
        assert_eq!(res.peer_counts.get("KC-ABCD-1234"), Some(&MAX_RECORDS_PER_PEER));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn prunes_records_older_than_30_days() {
        let path = temp_store_path("prune30d");
        let now = 1_800_000_000_000u64;
        let old_ts = now - MAX_RETENTION_MS - 5_000;
        let fresh_ts = now - 60_000;
        append_batch_at(
            &path,
            "KC-1111-2222",
            vec![
                make_rec("old-1", "peer", "很早的消息", old_ts),
                make_rec("fresh-1", "self", "刚刚发的消息", fresh_ts),
            ],
            now,
        )
        .unwrap();

        let res = list_history_at(&path, Some("KC-1111-2222"), now);
        assert_eq!(res.records.len(), 1);
        assert_eq!(res.records[0].id, "fresh-1");
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn disabled_mode_skips_writes_and_keeps_existing_until_cleared() {
        let path = temp_store_path("disabled");
        let now = 1_800_000_000_000u64;
        append_record_at(&path, "KC-3333-4444", make_rec("r1", "self", "hello", now), now).unwrap();
        assert!(!set_enabled_at(&path, false).unwrap());

        let (saved, enabled) =
            append_record_at(&path, "KC-3333-4444", make_rec("r2", "peer", "ephemeral", now + 1000), now + 1000)
                .unwrap();
        assert!(!enabled);
        assert!(saved.is_none());

        let res = list_history_at(&path, Some("KC-3333-4444"), now + 2000);
        assert!(!res.enabled);
        assert_eq!(res.records.len(), 1);
        assert_eq!(res.records[0].id, "r1");

        clear_history_at(&path, Some("KC-3333-4444")).unwrap();
        let after = list_history_at(&path, Some("KC-3333-4444"), now + 3000);
        assert!(!after.enabled);
        assert!(after.records.is_empty());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn update_record_text_syncs_moderation_and_batch_dedups() {
        let path = temp_store_path("mod");
        let now = 1_800_000_000_000u64;
        let r = make_rec("out-1", "self", "原始文案", now);
        append_record_at(&path, "KC-5555-6666", r.clone(), now).unwrap();

        let (added, _) = append_batch_at(
            &path,
            "KC-5555-6666",
            vec![r, make_rec("in-2", "peer", "喵喵", now + 1000)],
            now + 1000,
        )
        .unwrap();
        assert_eq!(added, 1);

        let (updated, _) =
            update_record_text_at(&path, "KC-5555-6666", "out-1", "喵喵喵~", now + 2000).unwrap();
        assert!(updated);
        let res = list_history_at(&path, Some("KC-5555-6666"), now + 3000);
        assert_eq!(res.records.len(), 2);
        assert_eq!(res.records[0].text, "喵喵喵~");
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn evicts_oldest_peers_above_80_and_rejects_anonymous_uids() {
        let path = temp_store_path("evict");
        let base_ts = 1_800_000_000_000u64;
        let (ignored, _) =
            append_record_at(&path, "stranger", make_rec("s1", "peer", "hi", base_ts), base_ts).unwrap();
        assert!(ignored.is_none());

        for i in 0..85u64 {
            let uid = format!("KC-{i:04}-AAAA");
            append_record_at(&path, &uid, make_rec("m", "peer", "hi", base_ts + i * 1000), base_ts + i * 1000)
                .unwrap();
        }
        let res = list_history_at(&path, None, base_ts + 90_000);
        assert_eq!(res.peer_counts.len(), MAX_STORED_PEERS);
        assert!(!res.peer_counts.contains_key("KC-0000-AAAA"));
        assert!(!res.peer_counts.contains_key("KC-0004-AAAA"));
        assert!(res.peer_counts.contains_key("KC-0005-AAAA"));
        assert!(res.peer_counts.contains_key("KC-0084-AAAA"));

        clear_history_at(&path, None).unwrap();
        let after = list_history_at(&path, None, base_ts + 91_000);
        assert!(after.peer_counts.is_empty());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
