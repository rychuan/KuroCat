use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

fn default_cat_breed() -> String {
    "black".to_string()
}

fn default_lao_wu_handover() -> bool {
    true
}

fn default_mcp_enabled() -> bool {
    true
}

fn default_privacy_password_guard() -> bool {
    true
}

fn default_expression_hotkeys() -> bool {
    true
}

// --- The anger plate's three settings (`LOCAL_FORK.md` #23) -------------------------------------
//
// They are plain `AppSettings` fields on purpose: the pet window, the OBS overlay and the menu all
// already read `kuro-settings`, so the plate needs no new command, no new event and no new file
// format. `serde(default = "…")` on each one is what lets a `settings.json` written by an older
// build (which has no `angerPlate*` keys at all) load without touching it.

/// The plate is on out of the box — it is a feature the owner chose, not an experiment.
fn default_anger_plate_enabled() -> bool {
    true
}

/// Round 65: the edge-leak arcs are on out of the box too; `false` only stops the overlay painting
/// them (the plate itself, its bake and its visibility are untouched).
fn default_anger_plate_arcs_enabled() -> bool {
    true
}

/// Round 94: **compat only** — the runtime no longer reads this field (the menu row is hidden and the
/// manual cap is gone). Kept so old settings round-trip; the value is normalised to `true`.
///
/// Round 78/82/84/87: let the live anger level set the intensity, capped by the manual tier + 1. The
/// level is charged by time spent typing (20 / 50 / 100 points at 20 / 15 / 50÷3 per second, i.e.
/// LV1/2/3 at 1 / 3 / 6 s; a gap over 0.2 s freezes it, 2 s without a real key clears it). The rise
/// into LV1 is also what starts the outburst. On by default; a wrong type falls back to on rather
/// than rejecting the whole settings file.
fn default_anger_plate_follow_anger() -> bool {
    true
}

fn deserialize_anger_plate_follow_anger<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    Ok(match raw {
        serde_json::Value::Bool(value) => value,
        _ => default_anger_plate_follow_anger(),
    })
}

/// Round 85: the left-middle `LV.n` badge is on out of the box. Off means no badge bake, no badge
/// warm-up and no badge canvas; the anger level keeps ticking for the arcs.
fn default_anger_plate_level_badge() -> bool {
    true
}

fn deserialize_anger_plate_level_badge<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    Ok(match raw {
        serde_json::Value::Bool(value) => value,
        _ => default_anger_plate_level_badge(),
    })
}

/// Round 66: the plate's position offset, in **keyboard-projected-width** units (1.0 = one keyboard
/// width; x positive right, y positive down). 0 is the shipped anchor.
fn default_anger_plate_offset() -> f32 {
    0.0
}

/// Input range of both offsets (`ANGER_PLATE_OFFSET_RANGE` in `src/local/angerPlate.ts`). The window
/// may still clamp the *effective* offset on screen; this is only what the menu can express.
const ANGER_PLATE_OFFSET_MIN: f32 = -0.5;
const ANGER_PLATE_OFFSET_MAX: f32 = 0.5;

/// Snap a stored offset onto the menu's 0.01 grid and its ±0.50 range. Anything non-finite (a
/// hand-edited `NaN`) is 0, not a reason to reject the whole settings file.
fn normalize_anger_plate_offset(raw: f32) -> f32 {
    if !raw.is_finite() {
        return default_anger_plate_offset();
    }
    let clamped = raw.clamp(ANGER_PLATE_OFFSET_MIN, ANGER_PLATE_OFFSET_MAX);
    (clamped * 100.0).round() / 100.0
}

/// `anger_plate_offset_x/y`'s own deserializer: `null`, a string or a boolean costs this one field
/// (it becomes 0), never the rest of `settings.json` — same protection as the hold's above.
fn deserialize_anger_plate_offset<'de, D>(deserializer: D) -> Result<f32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    let value = match raw {
        serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN) as f32,
        _ => f32::NAN,
    };
    Ok(normalize_anger_plate_offset(value))
}

/// **Relative** multiplier on the plate's final size, 1.0 = follow the pet's own scaling.
/// Clamped to 0.8…1.4 by `normalize_anger_plate_scale` on load and by the frontend whenever it is
/// read (`normalizeAngerPlateSettings` in `src/local/angerPlate.ts`), because a hand-edited
/// `settings.json` is the only way a value outside the slider's range can get here.
fn default_anger_plate_scale() -> f32 {
    1.0
}

/// Shake tier: 0 = low, 1 = medium (the shipped look), 2 = high. It only moves the entrance's
/// jitter/overshoot amplitudes; the glyphs and the lifetime are the same at all three.
/// Round 94: **compat only** — the manual intensity row is hidden and no runtime decision reads this
/// field any more. Kept so old settings round-trip.
fn default_anger_plate_shake() -> u8 {
    1
}

/// How long the plate **stays** on screen, in seconds — the hold segment only, not the whole
/// lifetime: 220 ms of pop-in and 260 ms of fade-out are hand feel rather than duration and are not
/// settings (`ANGER_PLATE_TIMING` in `src/local/angerPlate.ts`). So 3.0 means 220 + 3000 + 260 =
/// 3.48 s from the first frame to gone, and the menu's tooltip says so in as many words.
fn default_anger_plate_hold_sec() -> f32 {
    3.0
}

/// The three holds the menu's 「持续」 row can express, seconds. Anything else in `settings.json` is a
/// typo, not a request, so it snaps to the nearest of these (see the normalizer below).
pub const ANGER_PLATE_HOLD_TIERS: [f32; 3] = [2.0, 3.0, 5.0];

/// Snap a stored hold onto the menu's three tiers.
///
/// Two different failures, two different answers, and this is the one deliberate reading in this
/// field's story:
///
///   - a value **inside** 2.0…5.0 that is not a tier (4.0, 2.5) snaps to the nearest tier, because
///     the owner asked for something in that range and the row can only say 2 / 3 / 5;
///   - a value **outside** it — or not a number at all (a hand-edited `null`, a `NaN` — `serde`
///     rejects the former and this catches whatever gets past it) — falls back to the **default
///     3.0**, not to the nearest edge. 1 and 9 in that file are typos about the unit or the field,
///     and answering 「the smallest/largest allowed」 would silently give them a meaning they never
///     had, while 3.0 is exactly what an untouched `settings.json` does. The frontend clamps the
///     same way (`clampAngerPlateHoldSec`), which is what the node tests pin down.
pub fn normalize_anger_plate_hold_sec(raw: f32) -> f32 {
    let fallback = default_anger_plate_hold_sec();
    let [low, _, high] = ANGER_PLATE_HOLD_TIERS;
    if !raw.is_finite() || raw < low || raw > high {
        return fallback;
    }
    let mut best = ANGER_PLATE_HOLD_TIERS[0];
    let mut best_gap = (raw - best).abs();
    for tier in ANGER_PLATE_HOLD_TIERS.iter().copied() {
        let gap = (raw - tier).abs();
        if gap < best_gap {
            best = tier;
            best_gap = gap;
        }
    }
    best
}

/// `anger_plate_hold_sec`'s own deserializer: anything that is not a number (`null`, a string, a
/// boolean) becomes the default instead of failing the whole file.
///
/// Why not just `f32`: `serde` answers `invalid type: null, expected f32` for a hand-edited `null`,
/// and `load_settings` treats a failed parse as 「this file is broken」 and falls back to
/// `AppSettings::default()` — so one stray `null` would silently reset the window position, the
/// breed and every other preference the owner ever set. A setting whose whole story is 「three
/// tiers, and a typo is not one of them」 has no business doing that.
fn deserialize_anger_plate_hold_sec<'de, D>(deserializer: D) -> Result<f32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    let secs = match raw {
        serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN) as f32,
        _ => f32::NAN,
    };
    Ok(normalize_anger_plate_hold_sec(secs))
}

/// The frontend's slider range (`ANGER_PLATE_SCALE_RANGE` in `src/local/angerPlate.ts`).
const ANGER_PLATE_SCALE_MIN: f32 = 0.8;
const ANGER_PLATE_SCALE_MAX: f32 = 1.4;

/// Pull a stored scale into what the menu can express, exactly like `clampAngerPlateScale`:
/// anything that is not a number is the default, the range is the slider's, and the result keeps
/// the frontend's two decimals.
fn normalize_anger_plate_scale(raw: f32) -> f32 {
    if !raw.is_finite() {
        return default_anger_plate_scale();
    }
    let clamped = raw.clamp(ANGER_PLATE_SCALE_MIN, ANGER_PLATE_SCALE_MAX);
    (clamped * 100.0).round() / 100.0
}

/// The shake tier, the way `clampAngerPlateShake` reads it: 0 / 1 / 2 (rounded) or the default.
fn normalize_anger_plate_shake(raw: f64) -> u8 {
    let rounded = raw.round();
    if rounded.is_finite() && (0.0..=2.0).contains(&rounded) {
        rounded as u8
    } else {
        default_anger_plate_shake()
    }
}

/// `anger_plate_scale`'s own deserializer, for the same reason as the hold's above: a hand-edited
/// `null` or a wrong type must cost this one setting, not every preference in the file.
fn deserialize_anger_plate_scale<'de, D>(deserializer: D) -> Result<f32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    let value = match raw {
        serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN) as f32,
        _ => f32::NAN,
    };
    Ok(normalize_anger_plate_scale(value))
}

/// `anger_plate_shake`'s own deserializer: same protection, same fallback.
fn deserialize_anger_plate_shake<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    let value = match raw {
        serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        _ => f64::NAN,
    };
    Ok(normalize_anger_plate_shake(value))
}

// --- The anger plate's per-locale content overrides (`LOCAL_FORK.md` #23, plan-01 task A) --------
//
// Rust stores **only what the owner explicitly saved**. There is deliberately no default text and no
// default colour in this file: the single copy lives in `src/local/angerPlateContent.ts`, and a
// locale absent from `lines_by_locale` means "use it". That is why the default here is `version: 1` +
// an empty map, and why loading an old `settings.json` never materializes defaults into the file.

/// Schema version of the content block. Only v1 exists; a future value is preserved untouched.
fn default_anger_plate_content_version() -> u16 {
    1
}

/// One saved row: the text plus the six colours the plate draws with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AngerPlateLineSettings {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub fill_solid: String,
    #[serde(default)]
    pub edge: String,
    #[serde(default)]
    pub hard_edge: String,
    #[serde(default)]
    pub glow: String,
    #[serde(default)]
    pub extrude_from: String,
    #[serde(default)]
    pub extrude_to: String,
}

/// The whole content override: a schema version and the locales the owner saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AngerPlateContentSettings {
    #[serde(default = "default_anger_plate_content_version")]
    pub version: u16,
    #[serde(default)]
    pub lines_by_locale: BTreeMap<String, Vec<AngerPlateLineSettings>>,
}

impl Default for AngerPlateContentSettings {
    fn default() -> Self {
        Self {
            version: default_anger_plate_content_version(),
            lines_by_locale: BTreeMap::new(),
        }
    }
}

/// A content block this build cannot read (a wrong type, a broken row) degrades to "no overrides";
/// it must not take the rest of `settings.json` with it. Unknown fields are ignored by serde.
fn deserialize_anger_plate_content<'de, D>(
    deserializer: D,
) -> Result<AngerPlateContentSettings, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(normalize_anger_plate_content(
        AngerPlateContentSettings::deserialize(deserializer).unwrap_or_default(),
    ))
}

pub const ANGER_PLATE_CONTENT_MIN_LINES: usize = 3;
pub const ANGER_PLATE_CONTENT_MAX_LINES: usize = 8;
pub const ANGER_PLATE_TEXT_MAX_CODEPOINTS: usize = 16;

/// `#RRGGBB`, both cases — exactly what the menu's colour inputs emit.
pub fn is_anger_plate_hex(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

/// Normalize what is stored (trim text). Validation is a separate, read-only question.
pub fn normalize_anger_plate_content(
    mut content: AngerPlateContentSettings,
) -> AngerPlateContentSettings {
    for lines in content.lines_by_locale.values_mut() {
        for line in lines.iter_mut() {
            line.text = line.text.trim().to_string();
        }
    }
    content
}

/// First problem with one stored row, or `None`. Duplicate text is allowed (the row model keys colour
/// by position); empty/too long/control text and non-HEX colours are not.
pub fn anger_plate_line_problem(line: &AngerPlateLineSettings) -> Option<String> {
    let text = line.text.trim();
    if text.is_empty() {
        return Some("text: empty".to_string());
    }
    let codepoints = text.chars().count();
    if codepoints > ANGER_PLATE_TEXT_MAX_CODEPOINTS {
        return Some(format!(
            "text: {codepoints} code points (max {ANGER_PLATE_TEXT_MAX_CODEPOINTS})"
        ));
    }
    if text.chars().any(char::is_control) {
        return Some("text: control character".to_string());
    }
    for (name, value) in [
        ("fillSolid", &line.fill_solid),
        ("edge", &line.edge),
        ("hardEdge", &line.hard_edge),
        ("glow", &line.glow),
        ("extrudeFrom", &line.extrude_from),
        ("extrudeTo", &line.extrude_to),
    ] {
        if !is_anger_plate_hex(value) {
            return Some(format!("{name}: not #RRGGBB"));
        }
    }
    None
}

/// First problem with a locale's override, or `None`. A count outside 3–8 rejects the whole locale
/// (the frontend falls back to its single default source); a bad row is repaired row-by-row there.
pub fn anger_plate_locale_problem(lines: &[AngerPlateLineSettings]) -> Option<String> {
    if lines.len() < ANGER_PLATE_CONTENT_MIN_LINES || lines.len() > ANGER_PLATE_CONTENT_MAX_LINES {
        return Some(format!(
            "line count {} outside {}..={}",
            lines.len(),
            ANGER_PLATE_CONTENT_MIN_LINES,
            ANGER_PLATE_CONTENT_MAX_LINES
        ));
    }
    for (index, line) in lines.iter().enumerate() {
        if let Some(problem) = anger_plate_line_problem(line) {
            return Some(format!("line {}: {problem}", index + 1));
        }
    }
    None
}

/// First problem in any locale, or `None` — what a save guard would call before writing.
pub fn anger_plate_content_problem(content: &AngerPlateContentSettings) -> Option<String> {
    for (locale, lines) in &content.lines_by_locale {
        if let Some(problem) = anger_plate_locale_problem(lines) {
            return Some(format!("{locale}: {problem}"));
        }
    }
    None
}

pub fn default_pause_hotkey() -> String {
    "Alt+Shift+P".to_string()
}

pub fn default_desktop_hud_mode() -> String {
    "auto".to_string()
}

pub fn normalize_desktop_hud_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "always" | "show" | "visible" => "always".to_string(),
        "hidden" | "hide" | "off" => "hidden".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn default_hud_hotkey() -> String {
    "Alt+Shift+H".to_string()
}

/// Canonicalizes a user-configured global Pause/Resume hotkey string (e.g. `"Ctrl+Alt+P"`,
/// `"Alt+Shift+P"`, `"F9"`, or `""` when disabled). Returns `""` if disabled or invalid.
pub fn normalize_pause_hotkey(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("off")
    {
        return String::new();
    }
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut key: Option<String> = None;

    for part in trimmed.split('+') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let lower = token.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" | "cmd" | "command" | "meta" | "super" => {
                has_ctrl = true;
                continue;
            }
            "alt" | "option" | "opt" => {
                has_alt = true;
                continue;
            }
            "shift" => {
                has_shift = true;
                continue;
            }
            _ => {}
        }
        if key.is_some() {
            return String::new();
        }
        let canonical = canonicalize_hotkey_key(&lower);
        if canonical.is_none() {
            return String::new();
        }
        key = canonical;
    }

    let Some(k) = key else {
        return String::new();
    };
    let is_standalone_safe = matches!(
        k.as_str(),
        "F1" | "F2"
            | "F3"
            | "F4"
            | "F5"
            | "F6"
            | "F7"
            | "F8"
            | "F9"
            | "F10"
            | "F11"
            | "F12"
            | "Pause"
            | "ScrollLock"
    );
    if !is_standalone_safe && !has_ctrl && !has_alt && !has_shift {
        return String::new();
    }

    let mut out: Vec<&str> = Vec::with_capacity(4);
    if has_ctrl {
        out.push("Ctrl");
    }
    if has_alt {
        out.push("Alt");
    }
    if has_shift {
        out.push("Shift");
    }
    out.push(&k);
    out.join("+")
}

fn canonicalize_hotkey_key(lower: &str) -> Option<String> {
    if lower.len() == 1 {
        let ch = lower.chars().next()?;
        if ch.is_ascii_alphabetic() {
            return Some(ch.to_ascii_uppercase().to_string());
        }
        if ch.is_ascii_digit() {
            return Some(ch.to_string());
        }
    }
    if let Some(rest) = lower.strip_prefix("key") {
        if rest.len() == 1 && rest.chars().next()?.is_ascii_alphabetic() {
            return Some(rest.to_ascii_uppercase());
        }
    }
    if let Some(rest) = lower.strip_prefix("digit") {
        if rest.len() == 1 && rest.chars().next()?.is_ascii_digit() {
            return Some(rest.to_string());
        }
    }
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u8>() {
            if (1..=12).contains(&n) {
                return Some(format!("F{n}"));
            }
        }
    }
    let named = match lower {
        "pause" => "Pause",
        "scrolllock" | "scroll" => "ScrollLock",
        "insert" | "ins" => "Insert",
        "delete" | "del" => "Delete",
        "home" => "Home",
        "end" => "End",
        "pageup" | "pgup" => "PageUp",
        "pagedown" | "pgdn" => "PageDown",
        "space" | "spacebar" => "Space",
        "backquote" | "`" | "~" => "Backquote",
        "minus" | "-" => "Minus",
        "equal" | "=" => "Equal",
        "bracketleft" | "[" => "BracketLeft",
        "bracketright" | "]" => "BracketRight",
        "semicolon" | ";" => "Semicolon",
        "quote" | "'" => "Quote",
        "comma" | "," => "Comma",
        "period" | "." => "Period",
        "slash" | "/" => "Slash",
        "backslash" | "\\" => "Backslash",
        _ => return None,
    };
    Some(named.to_string())
}

/// Parses a normalized hotkey spec into `(ctrl, alt, shift, win_vk)` for OS registration & matching.
pub fn parse_pause_hotkey_vk(raw: &str) -> Option<(bool, bool, bool, u32)> {
    let norm = normalize_pause_hotkey(raw);
    if norm.is_empty() {
        return None;
    }
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut vk: Option<u32> = None;
    for part in norm.split('+') {
        match part {
            "Ctrl" => ctrl = true,
            "Alt" => alt = true,
            "Shift" => shift = true,
            k => {
                vk = hotkey_key_to_win_vk(k);
            }
        }
    }
    Some((ctrl, alt, shift, vk?))
}

fn hotkey_key_to_win_vk(key: &str) -> Option<u32> {
    if key.len() == 1 {
        let b = key.as_bytes()[0];
        if b.is_ascii_uppercase() || b.is_ascii_digit() {
            return Some(u32::from(b));
        }
    }
    if let Some(rest) = key.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u32>() {
            if (1..=12).contains(&n) {
                return Some(0x70 + (n - 1));
            }
        }
    }
    let code = match key {
        "Pause" => 0x13,
        "ScrollLock" => 0x91,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "Space" => 0x20,
        "Backquote" => 0xC0,
        "Minus" => 0xBD,
        "Equal" => 0xBB,
        "BracketLeft" => 0xDB,
        "BracketRight" => 0xDD,
        "Semicolon" => 0xBA,
        "Quote" => 0xDE,
        "Comma" => 0xBC,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backslash" => 0xDC,
        _ => return None,
    };
    Some(code)
}

fn default_autostart() -> bool {
    true
}

fn default_mcp_port() -> u16 {
    27420
}

fn default_obs_enabled() -> bool {
    false
}

fn default_obs_port() -> u16 {
    27421
}

fn default_obs_hide_pet() -> bool {
    false
}

pub fn default_opacity() -> f64 {
    1.0
}

pub fn normalize_opacity(raw: f64) -> f64 {
    if !raw.is_finite() {
        return default_opacity();
    }
    let normalized = if raw >= 10.0 && raw <= 100.0 {
        raw / 100.0
    } else {
        raw
    };
    normalized.clamp(0.20, 1.0)
}

pub fn default_sound_volume() -> f64 {
    1.0
}

pub fn normalize_sound_volume(raw: f64) -> f64 {
    if !raw.is_finite() {
        return default_sound_volume();
    }
    let normalized = if raw >= 10.0 && raw <= 100.0 {
        raw / 100.0
    } else {
        raw
    };
    normalized.clamp(0.0, 1.0)
}

fn default_live_chroma_color() -> String {
    "blue".to_string()
}

pub fn normalize_live_chroma_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "green" => "green".to_string(),
        "magenta" => "magenta".to_string(),
        _ => "blue".to_string(),
    }
}

pub fn default_render_mode() -> String {
    "3d".to_string()
}

pub fn normalize_render_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "2d" => "2d".to_string(),
        _ => "3d".to_string(),
    }
}

pub fn default_collar_color() -> String {
    "none".to_string()
}

pub fn normalize_collar_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "red" => "red".to_string(),
        "blue" => "blue".to_string(),
        "pink" => "pink".to_string(),
        "green" => "green".to_string(),
        _ => "none".to_string(),
    }
}

pub fn default_cat_tag_name_for_locale(cat_id: &str, locale: &str) -> &'static str {
    let is_zh = locale
        .trim()
        .replace('_', "-")
        .to_ascii_lowercase()
        .split('-')
        .next()
        .is_some_and(|primary| primary == "zh");
    if is_zh {
        match cat_id {
            "black" => "Kuro",
            "ragdoll" => "朵朵",
            "orange-tabby" => "大橘",
            "calico" => "花卷",
            "tuxedo" => "奥利奥",
            "siamese" => "煤球",
            _ => "",
        }
    } else {
        match cat_id {
            "black" => "Kuro",
            "ragdoll" => "Latte",
            "orange-tabby" => "Mango",
            "calico" => "Mochi",
            "tuxedo" => "Oreo",
            "siamese" => "Mocha",
            _ => "",
        }
    }
}

#[allow(dead_code)]
pub fn default_cat_tag_name(cat_id: &str) -> &'static str {
    default_cat_tag_name_for_locale(cat_id, "zh-CN")
}

pub fn normalize_name_tag_text(raw: &str) -> String {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.chars().take(8).collect()
}

pub fn default_name_tag_material() -> String {
    "silver".to_string()
}

pub fn normalize_name_tag_material(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "gold" => "gold".to_string(),
        "silver" => "silver".to_string(),
        "rose" => "rose".to_string(),
        "cobalt" => "cobalt".to_string(),
        "obsidian" => "obsidian".to_string(),
        "cream" => "cream".to_string(),
        "crimson" => "crimson".to_string(),
        _ => "silver".to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatNameTagEntry {
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_name_tag_material")]
    pub material: String,
}

pub fn normalize_cat_name_tags(
    raw: BTreeMap<String, CatNameTagEntry>,
) -> BTreeMap<String, CatNameTagEntry> {
    let mut out = BTreeMap::new();
    for (k, v) in raw {
        if out.len() >= 128 {
            break;
        }
        let id = k.trim().to_string();
        if id.is_empty() || crate::cats::is_non_cat_breed(&id) {
            continue;
        }
        out.insert(
            id,
            CatNameTagEntry {
                hidden: v.hidden,
                name: normalize_name_tag_text(&v.name),
                material: normalize_name_tag_material(&v.material),
            },
        );
    }
    out
}

pub fn default_headphone_mode() -> String {
    "off".to_string()
}

pub fn normalize_headphone_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" => "auto".to_string(),
        "on" => "on".to_string(),
        _ => "off".to_string(),
    }
}

pub fn default_tablet_mode() -> String {
    "auto".to_string()
}

pub fn normalize_tablet_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "mouse" => "mouse".to_string(),
        "tablet" => "tablet".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn default_gamepad_mode() -> String {
    "auto".to_string()
}

pub fn normalize_gamepad_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "off" => "off".to_string(),
        "on" => "on".to_string(),
        _ => "auto".to_string(),
    }
}

pub fn default_eye_gaze_mode() -> String {
    "screen".to_string()
}

pub fn normalize_eye_gaze_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "window" => "window".to_string(),
        _ => "screen".to_string(),
    }
}

pub fn default_hover_fade_mode() -> String {
    "off".to_string()
}

pub fn normalize_hover_fade_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ctrl" => "ctrl".to_string(),
        "locked" => "locked".to_string(),
        _ => "off".to_string(),
    }
}

pub fn default_obs_eye_anchor() -> String {
    "center".to_string()
}

pub fn normalize_obs_eye_anchor(raw: &str) -> String {
    let norm: String = raw
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .replace('_', "-");
    match norm.as_str() {
        "bottom-left" | "bottomleft" | "lower-left" | "lowerleft" | "bl" => {
            "bottom-left".to_string()
        }
        "bottom-right" | "bottomright" | "lower-right" | "lowerright" | "br" => {
            "bottom-right".to_string()
        }
        "top-left" | "topleft" | "upper-left" | "upperleft" | "tl" => "top-left".to_string(),
        "top-right" | "topright" | "upper-right" | "upperright" | "tr" => "top-right".to_string(),
        "left" | "mid-left" | "middle-left" | "l" => "left".to_string(),
        "right" | "mid-right" | "middle-right" | "r" => "right".to_string(),
        "top" | "top-center" | "top-middle" | "t" => "top".to_string(),
        "bottom" | "bottom-center" | "bottom-middle" | "b" => "bottom".to_string(),
        _ => "center".to_string(),
    }
}

pub const FPS_CAP_UNCAPPED: u16 = 999;

pub fn default_fps_cap() -> u16 {
    0
}

pub fn normalize_fps_cap(raw: u16) -> u16 {
    match raw {
        30 => 30,
        60 => 60,
        FPS_CAP_UNCAPPED => FPS_CAP_UNCAPPED,
        _ => 0,
    }
}

pub fn default_language() -> String {
    "auto".to_string()
}

pub fn default_treat_flavor() -> String {
    "tuna".to_string()
}

pub fn default_companion_mode() -> String {
    "clingy".to_string()
}

pub fn normalize_companion_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "quiet" | "off" => "quiet".to_string(),
        _ => "clingy".to_string(),
    }
}

pub fn default_companion_bubble_style() -> String {
    "text".to_string()
}

pub fn normalize_companion_bubble_style(_raw: &str) -> String {
    "text".to_string()
}

pub fn default_companion_night_lamp() -> bool {
    true
}

pub fn normalize_treat_flavor(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "chicken" => "chicken".to_string(),
        "salmon" => "salmon".to_string(),
        "bonito" => "bonito".to_string(),
        "lobster" => "lobster".to_string(),
        _ => "tuna".to_string(),
    }
}

pub fn normalize_language(raw: &str) -> String {
    crate::i18n::normalize_language_setting(raw)
}

pub fn default_keyboard_layout() -> String {
    if cfg!(feature = "layout-108") {
        "108".to_string()
    } else if cfg!(target_os = "macos") {
        "macbook".to_string()
    } else {
        "65".to_string()
    }
}

pub fn normalize_keyboard_layout(raw: &str) -> String {
    match raw.trim() {
        "108" => "108".to_string(),
        "98" => "98".to_string(),
        "macbook" => "macbook".to_string(),
        "alice" => "alice".to_string(),
        _ => "65".to_string(),
    }
}

pub fn default_keyboard_orientation() -> String {
    "cat".to_string()
}

pub fn normalize_keyboard_orientation(raw: &str) -> String {
    if raw.trim() == "viewer" {
        "viewer".to_string()
    } else {
        "cat".to_string()
    }
}

pub fn default_tail_key_mode() -> String {
    "smart".to_string()
}

pub fn normalize_tail_key_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "custom" => "custom".to_string(),
        "edge" => "edge".to_string(),
        "off" => "off".to_string(),
        _ => "smart".to_string(),
    }
}

pub fn default_tail_key_ids() -> Vec<String> {
    vec![
        "enter".to_string(),
        "space".to_string(),
        "bs".to_string(),
        "esc".to_string(),
    ]
}

pub fn normalize_tail_key_ids(raw: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len().min(120));
    for item in raw {
        let clean: String = item
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .take(24)
            .collect();
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
            if out.len() >= 120 {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub x: Option<i32>,
    pub y: Option<i32>,
    #[cfg(any(target_os = "macos", test))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_origin_x: Option<f64>,
    #[cfg(any(target_os = "macos", test))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_origin_y: Option<f64>,
    #[cfg(target_os = "macos")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_id: Option<String>,
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows_display_id: Option<String>,
    pub scale: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    pub always_on_top: bool,
    #[serde(default)]
    pub yield_on_fullscreen: bool,
    pub click_through_locked: bool,
    pub show_key_bubbles: bool,
    pub sound_enabled: bool,
    #[serde(default)]
    pub idle_purr_enabled: bool,
    #[serde(default)]
    pub typing_sound_enabled: bool,
    #[serde(default = "default_sound_volume")]
    pub sound_volume: f64,
    #[serde(default)]
    pub sound_muted: bool,
    #[serde(default = "default_expression_hotkeys")]
    pub expression_hotkeys: bool,
    #[serde(default = "default_pause_hotkey")]
    pub pause_hotkey: String,
    #[serde(default = "default_desktop_hud_mode")]
    pub desktop_hud_mode: String,
    #[serde(default = "default_hud_hotkey")]
    pub hud_hotkey: String,
    #[serde(default = "default_autostart")]
    pub autostart: bool,
    #[serde(default)]
    pub autostart_admin: bool,
    #[serde(default = "default_cat_breed")]
    pub cat_breed: String,
    #[serde(default = "default_lao_wu_handover")]
    pub lao_wu_handover: bool,
    #[serde(default = "default_mcp_enabled")]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default = "default_keyboard_layout")]
    pub keyboard_layout: String,
    #[serde(default)]
    pub trackpad_enabled: bool,
    #[serde(default)]
    pub white_keyboard: bool,
    #[serde(default = "default_anger_plate_enabled")]
    pub anger_plate_enabled: bool,
    #[serde(default = "default_anger_plate_arcs_enabled")]
    pub anger_plate_arcs_enabled: bool,
    #[serde(
        default = "default_anger_plate_follow_anger",
        deserialize_with = "deserialize_anger_plate_follow_anger"
    )]
    pub anger_plate_follow_anger: bool,
    #[serde(
        default = "default_anger_plate_level_badge",
        deserialize_with = "deserialize_anger_plate_level_badge"
    )]
    pub anger_plate_level_badge: bool,
    #[serde(
        default = "default_anger_plate_offset",
        deserialize_with = "deserialize_anger_plate_offset"
    )]
    pub anger_plate_offset_x: f32,
    #[serde(
        default = "default_anger_plate_offset",
        deserialize_with = "deserialize_anger_plate_offset"
    )]
    pub anger_plate_offset_y: f32,
    #[serde(
        default = "default_anger_plate_scale",
        deserialize_with = "deserialize_anger_plate_scale"
    )]
    pub anger_plate_scale: f32,
    #[serde(
        default = "default_anger_plate_shake",
        deserialize_with = "deserialize_anger_plate_shake"
    )]
    pub anger_plate_shake: u8,
    #[serde(
        default = "default_anger_plate_hold_sec",
        deserialize_with = "deserialize_anger_plate_hold_sec"
    )]
    pub anger_plate_hold_sec: f32,
    #[serde(default, deserialize_with = "deserialize_anger_plate_content")]
    pub anger_plate_content: AngerPlateContentSettings,
    #[serde(default = "default_keyboard_orientation")]
    pub keyboard_orientation: String,
    #[serde(default = "default_privacy_password_guard")]
    pub privacy_password_guard: bool,
    #[serde(default = "default_tail_key_mode")]
    pub tail_key_mode: String,
    #[serde(default = "default_tail_key_ids")]
    pub tail_key_ids: Vec<String>,
    #[serde(default = "default_obs_enabled")]
    pub obs_enabled: bool,
    #[serde(default = "default_obs_port")]
    pub obs_port: u16,
    #[serde(default = "default_obs_hide_pet")]
    pub obs_hide_pet: bool,
    #[serde(default = "default_obs_eye_anchor")]
    pub obs_eye_anchor: String,
    #[serde(default)]
    pub live_capture_enabled: bool,
    #[serde(default = "default_live_chroma_color")]
    pub live_chroma_color: String,
    #[serde(default)]
    pub live_hide_pet: bool,
    #[serde(default = "default_render_mode")]
    pub render_mode: String,
    #[serde(default = "default_collar_color")]
    pub collar_color: String,
    #[serde(default)]
    pub cat_name_tags: BTreeMap<String, CatNameTagEntry>,
    #[serde(default = "default_headphone_mode")]
    pub headphone_mode: String,
    #[serde(default = "default_tablet_mode")]
    pub tablet_mode: String,
    #[serde(default = "default_gamepad_mode")]
    pub gamepad_mode: String,
    #[serde(default = "default_eye_gaze_mode")]
    pub eye_gaze_mode: String,
    #[serde(default = "default_hover_fade_mode")]
    pub hover_fade_mode: String,
    #[serde(default = "default_fps_cap")]
    pub fps_cap: u16,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_treat_flavor")]
    pub treat_flavor: String,
    #[serde(default)]
    pub treat_fed_count: u32,
    #[serde(default = "default_companion_mode")]
    pub companion_mode: String,
    #[serde(default = "default_companion_bubble_style")]
    pub companion_bubble_style: String,
    #[serde(default = "default_companion_night_lamp")]
    pub companion_night_lamp: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            #[cfg(any(target_os = "macos", test))]
            mac_origin_x: None,
            #[cfg(any(target_os = "macos", test))]
            mac_origin_y: None,
            #[cfg(target_os = "macos")]
            display_id: None,
            #[cfg(windows)]
            windows_display_id: None,
            scale: 1.0,
            opacity: default_opacity(),
            always_on_top: true,
            yield_on_fullscreen: false,
            click_through_locked: false,
            show_key_bubbles: true,
            sound_enabled: true,
            idle_purr_enabled: false,
            typing_sound_enabled: false,
            sound_volume: default_sound_volume(),
            sound_muted: false,
            expression_hotkeys: default_expression_hotkeys(),
            pause_hotkey: default_pause_hotkey(),
            desktop_hud_mode: default_desktop_hud_mode(),
            hud_hotkey: default_hud_hotkey(),
            autostart: default_autostart(),
            autostart_admin: false,
            cat_breed: default_cat_breed(),
            lao_wu_handover: default_lao_wu_handover(),
            mcp_enabled: default_mcp_enabled(),
            mcp_port: default_mcp_port(),
            keyboard_layout: default_keyboard_layout(),
            trackpad_enabled: false,
            white_keyboard: false,
            anger_plate_enabled: default_anger_plate_enabled(),
            anger_plate_arcs_enabled: default_anger_plate_arcs_enabled(),
            anger_plate_follow_anger: default_anger_plate_follow_anger(),
            anger_plate_level_badge: default_anger_plate_level_badge(),
            anger_plate_offset_x: default_anger_plate_offset(),
            anger_plate_offset_y: default_anger_plate_offset(),
            anger_plate_scale: default_anger_plate_scale(),
            anger_plate_shake: default_anger_plate_shake(),
            anger_plate_hold_sec: default_anger_plate_hold_sec(),
            anger_plate_content: AngerPlateContentSettings::default(),
            keyboard_orientation: default_keyboard_orientation(),
            privacy_password_guard: default_privacy_password_guard(),
            tail_key_mode: default_tail_key_mode(),
            tail_key_ids: default_tail_key_ids(),
            obs_enabled: default_obs_enabled(),
            obs_port: default_obs_port(),
            obs_hide_pet: default_obs_hide_pet(),
            obs_eye_anchor: default_obs_eye_anchor(),
            live_capture_enabled: false,
            live_chroma_color: default_live_chroma_color(),
            live_hide_pet: false,
            render_mode: default_render_mode(),
            collar_color: default_collar_color(),
            cat_name_tags: BTreeMap::new(),
            headphone_mode: default_headphone_mode(),
            tablet_mode: default_tablet_mode(),
            gamepad_mode: default_gamepad_mode(),
            eye_gaze_mode: default_eye_gaze_mode(),
            hover_fade_mode: default_hover_fade_mode(),
            fps_cap: default_fps_cap(),
            language: default_language(),
            treat_flavor: default_treat_flavor(),
            treat_fed_count: 0,
            companion_mode: default_companion_mode(),
            companion_bubble_style: default_companion_bubble_style(),
            companion_night_lamp: default_companion_night_lamp(),
        }
    }
}

pub fn app_data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        base.join("kuro-cat-pet")
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join("Library")
            .join("Application Support")
            .join("kuro-cat-pet")
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join(".config").join("kuro-cat-pet")
    }
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("settings.json")
}

pub fn load_settings() -> AppSettings {
    let path = config_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&content) {
            #[cfg(any(target_os = "macos", test))]
            {
                if parsed.mac_origin_x.is_some_and(|v| !v.is_finite()) {
                    parsed.mac_origin_x = None;
                }
                if parsed.mac_origin_y.is_some_and(|v| !v.is_finite()) {
                    parsed.mac_origin_y = None;
                }
            }
            parsed.scale = parsed.scale.clamp(0.20, 2.00);
            parsed.opacity = normalize_opacity(parsed.opacity);
            parsed.sound_volume = normalize_sound_volume(parsed.sound_volume);
            parsed.keyboard_layout = normalize_keyboard_layout(&parsed.keyboard_layout);
            parsed.tail_key_mode = normalize_tail_key_mode(&parsed.tail_key_mode);
            parsed.tail_key_ids = normalize_tail_key_ids(&parsed.tail_key_ids);
            parsed.render_mode = normalize_render_mode(&parsed.render_mode);
            if parsed.render_mode == "2d" && parsed.cat_breed == "naiwa" {
                parsed.cat_breed = "black".to_string();
            }
            parsed.live_chroma_color = normalize_live_chroma_color(&parsed.live_chroma_color);
            parsed.collar_color = normalize_collar_color(&parsed.collar_color);
            parsed.cat_name_tags = normalize_cat_name_tags(parsed.cat_name_tags);
            parsed.headphone_mode = normalize_headphone_mode(&parsed.headphone_mode);
            parsed.tablet_mode = normalize_tablet_mode(&parsed.tablet_mode);
            parsed.gamepad_mode = normalize_gamepad_mode(&parsed.gamepad_mode);
            parsed.eye_gaze_mode = normalize_eye_gaze_mode(&parsed.eye_gaze_mode);
            parsed.hover_fade_mode = normalize_hover_fade_mode(&parsed.hover_fade_mode);
            parsed.obs_eye_anchor = normalize_obs_eye_anchor(&parsed.obs_eye_anchor);
            parsed.fps_cap = normalize_fps_cap(parsed.fps_cap);
            parsed.language = normalize_language(&parsed.language);
            parsed.pause_hotkey = normalize_pause_hotkey(&parsed.pause_hotkey);
            // The plate's settings are *menu settings*, not free numbers: a hand-edited or stale
            // `settings.json` cannot put the plate on a size, shake tier or hold the menu cannot
            // express. Read next to the other `normalize_*` passes on purpose — this file is where
            // a stored value stops being the file's and starts being the app's.
            parsed.anger_plate_scale = normalize_anger_plate_scale(parsed.anger_plate_scale);
            parsed.anger_plate_shake = normalize_anger_plate_shake(parsed.anger_plate_shake as f64);
            parsed.anger_plate_hold_sec = normalize_anger_plate_hold_sec(parsed.anger_plate_hold_sec);
            parsed.anger_plate_offset_x = normalize_anger_plate_offset(parsed.anger_plate_offset_x);
            parsed.anger_plate_offset_y = normalize_anger_plate_offset(parsed.anger_plate_offset_y);
            parsed.anger_plate_content =
                normalize_anger_plate_content(parsed.anger_plate_content);
            parsed.desktop_hud_mode = normalize_desktop_hud_mode(&parsed.desktop_hud_mode);
            parsed.hud_hotkey = normalize_pause_hotkey(&parsed.hud_hotkey);
            parsed.treat_flavor = normalize_treat_flavor(&parsed.treat_flavor);
            parsed.companion_mode = normalize_companion_mode(&parsed.companion_mode);
            parsed.companion_bubble_style =
                normalize_companion_bubble_style(&parsed.companion_bubble_style);
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn save_settings(settings: &AppSettings) {
    let _ = try_save_settings(settings);
}

pub fn try_save_settings(settings: &AppSettings) -> std::io::Result<()> {
    static NEXT_WRITE: AtomicUsize = AtomicUsize::new(0);
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?;
    let write_id = NEXT_WRITE.fetch_add(1, Ordering::Relaxed);
    let temporary_path = path.with_extension(format!("json.{}.{write_id}.tmp", std::process::id()));
    let result = fs::write(&temporary_path, json).and_then(|()| fs::rename(&temporary_path, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary_path);
    }
    result
}

#[cfg(windows)]
fn clear_or_approve_startup_approved_subkey(subkey_name: &str, enabled: bool) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_BINARY,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let subkey = to_wide(subkey_name);
    let value_name = to_wide("KuroCat");
    let legacy_value_name = to_wide("KuroCatPet");

    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        ) != 0
        {
            return;
        }
        let _ = RegDeleteValueW(hkey, legacy_value_name.as_ptr());
        let del_st = RegDeleteValueW(hkey, value_name.as_ptr());
        if enabled && del_st != 0 && del_st != ERROR_FILE_NOT_FOUND {
            // Fallback: write Windows' canonical 12-byte Enabled approval record (`02 00 ...`)
            // if deleting the disabled StartupApproved value was rejected.
            const ENABLED_RECORD: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            let _ = RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_BINARY,
                ENABLED_RECORD.as_ptr(),
                ENABLED_RECORD.len() as u32,
            );
        }
        RegCloseKey(hkey);
    }
}

#[cfg(windows)]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    let value_name = to_wide("KuroCat");
    let legacy_value_name = to_wide("KuroCatPet");

    let result = unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = if enabled {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        } else {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status != 0 {
            if !enabled && status == ERROR_FILE_NOT_FOUND {
                clear_or_approve_startup_approved_subkey(
                    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run",
                    false,
                );
                #[cfg(target_arch = "x86")]
                clear_or_approve_startup_approved_subkey(
                    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32",
                    false,
                );
                return Ok(());
            }
            return Err(format!("RegCreateKeyExW/RegOpenKeyExW failed with code {}", status));
        }

        // Clean up legacy autostart key so users upgrading from <=v4.2 never run two copies
        let _ = RegDeleteValueW(hkey, legacy_value_name.as_ptr());

        let write_res = if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .to_string();
            let quoted = format!("\"{}\"", exe);
            let data = to_wide(&quoted);
            let byte_len = (data.len() * std::mem::size_of::<u16>()) as u32;
            let st = RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data.as_ptr() as *const u8,
                byte_len,
            );
            if st == 0 {
                Ok(())
            } else {
                Err(format!("RegSetValueExW failed with code {}", st))
            }
        } else {
            let _ = RegDeleteValueW(hkey, value_name.as_ptr());
            Ok(())
        };

        RegCloseKey(hkey);
        write_res
    };

    if result.is_ok() {
        // Clear any Windows 10/11 Task Manager / Settings `StartupApproved\Run` disabled bit
        // so re-enabling autostart inside KuroCat (or reinstalling) takes effect immediately (#282).
        clear_or_approve_startup_approved_subkey(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run",
            enabled,
        );
        #[cfg(target_arch = "x86")]
        clear_or_approve_startup_approved_subkey(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32",
            enabled,
        );
    }

    result
}

#[cfg(target_os = "macos")]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let agents_dir = PathBuf::from(home).join("Library").join("LaunchAgents");
    let plist_path = agents_dir.join("com.kurocat.pet.plist");

    if enabled {
        fs::create_dir_all(&agents_dir).map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.kurocat.pet</string>
    <key>ProgramArguments</key>
    <array>
        <string>{}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#,
            exe
        );
        fs::write(plist_path, plist).map_err(|e| e.to_string())
    } else {
        if plist_path.exists() {
            let _ = fs::remove_file(plist_path);
        }
        Ok(())
    }
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    let config_root = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
            PathBuf::from(home).join(".config")
        });
    let autostart_dir = config_root.join("autostart");
    let desktop_path = autostart_dir.join("kurocat.desktop");

    if enabled {
        fs::create_dir_all(&autostart_dir).map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let entry = format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=KuroCat\n\
             Comment=Minimalist desktop cat typing & mouse companion\n\
             Exec=\"{exe}\"\n\
             Icon=KuroCat\n\
             Terminal=false\n\
             X-GNOME-Autostart-enabled=true\n",
            exe = exe.replace('"', "\\\"")
        );
        fs::write(desktop_path, entry).map_err(|e| e.to_string())
    } else {
        if desktop_path.exists() {
            let _ = fs::remove_file(desktop_path);
        }
        Ok(())
    }
}

#[cfg(windows)]
pub fn create_desktop_shortcut() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe_path.to_string_lossy().replace('\'', "''");
    let work_dir = exe_path
        .parent()
        .map(|p| p.to_string_lossy().replace('\'', "''"))
        .unwrap_or_default();

    let script = format!(
        "$desktop = [Environment]::GetFolderPath('Desktop'); \
         $lnk = Join-Path $desktop 'KuroCat.lnk'; \
         $ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut($lnk); \
         $s.TargetPath = '{exe}'; \
         $s.WorkingDirectory = '{wd}'; \
         $s.IconLocation = '{exe},0'; \
         $s.Description = 'KuroCat Desktop Companion'; \
         $s.Save(); \
         Write-Output $lnk",
        exe = exe_str,
        wd = work_dir,
    );

    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed to invoke PowerShell: {}", e))?;

    if output.status.success() {
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(path)
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            "Failed to create desktop shortcut".to_string()
        } else {
            err
        })
    }
}

#[cfg(not(windows))]
pub fn create_desktop_shortcut() -> Result<String, String> {
    Ok("Desktop shortcut is managed via Applications on this OS".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_key_mode_normalizes_safely() {
        assert_eq!(normalize_tail_key_mode("smart"), "smart");
        assert_eq!(normalize_tail_key_mode(" CUSTOM "), "custom");
        assert_eq!(normalize_tail_key_mode("edge"), "edge");
        assert_eq!(normalize_tail_key_mode("OFF"), "off");
        assert_eq!(normalize_tail_key_mode("invalid"), "smart");
    }

    #[test]
    fn tail_key_ids_dedupes_and_sanitizes() {
        let raw = vec![
            "Enter".to_string(),
            " enter ".to_string(),
            "NP_0".to_string(),
            "bad-key!$".to_string(),
            "".to_string(),
        ];
        assert_eq!(
            normalize_tail_key_ids(&raw),
            vec!["enter".to_string(), "np_0".to_string(), "badkey".to_string()]
        );
    }

    #[test]
    fn legacy_settings_json_deserializes_with_tail_defaults() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.tail_key_mode, "smart");
        assert_eq!(parsed.tail_key_ids, default_tail_key_ids());
        assert!(!parsed.typing_sound_enabled);
    }

    #[test]
    fn typing_sound_enabled_round_trips_camel_case() {
        let raw = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "typingSoundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(raw).expect("settings with typingSoundEnabled should parse");
        assert!(parsed.typing_sound_enabled);

        let serialized = serde_json::to_value(&parsed).expect("settings should serialize");
        assert_eq!(serialized.get("typingSoundEnabled").and_then(|v| v.as_bool()), Some(true));

        let round_tripped: AppSettings = serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.typing_sound_enabled);
    }

    /// `LOCAL_FORK.md` #23: the anger plate's settings have to survive both directions — an old
    /// `settings.json` without them (defaults), and a round trip through the camelCase wire format
    /// the frontend actually reads (`angerPlateEnabled` / `angerPlateScale` / `angerPlateShake` /
    /// `angerPlateHoldSec`).
    #[test]
    fn anger_plate_defaults_load_from_legacy_settings_and_round_trip() {
        // A settings.json written before this feature existed: no angerPlate* keys at all.
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 0.47,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "whiteKeyboard": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(parsed.anger_plate_enabled, "字牌默认必须是开着的");
        assert!(parsed.anger_plate_arcs_enabled, "电弧默认必须是开着的");
        assert!(parsed.anger_plate_follow_anger, "跟随怒气默认必须是开着的");
        assert_eq!(parsed.anger_plate_offset_x, 0.0, "X 偏移默认必须是 0");
        assert_eq!(parsed.anger_plate_offset_y, 0.0, "Y 偏移默认必须是 0");
        assert_eq!(parsed.anger_plate_scale, 1.0, "尺寸默认必须是 1.0（跟随宠物缩放）");
        assert_eq!(parsed.anger_plate_shake, 1, "强度默认必须是中档");
        assert_eq!(parsed.anger_plate_hold_sec, 3.0, "持续默认必须是 3 秒（总 3.48 秒）");

        // Default (a fresh install) agrees with the legacy-load answer.
        let fresh = AppSettings::default();
        assert!(fresh.anger_plate_enabled);
        assert!(fresh.anger_plate_arcs_enabled);
        assert!(fresh.anger_plate_follow_anger);
        assert_eq!(fresh.anger_plate_offset_x, 0.0);
        assert_eq!(fresh.anger_plate_offset_y, 0.0);
        assert_eq!(fresh.anger_plate_scale, 1.0);
        assert_eq!(fresh.anger_plate_shake, 1);
        assert_eq!(fresh.anger_plate_hold_sec, 3.0);

        // CamelCase round-trip: what `update_settings` stores and what `kuro-settings` carries.
        let mut s = AppSettings::default();
        s.anger_plate_enabled = false;
        s.anger_plate_arcs_enabled = false;
        s.anger_plate_follow_anger = false;
        s.anger_plate_offset_x = 0.25;
        s.anger_plate_offset_y = -0.1;
        s.anger_plate_scale = 1.35;
        s.anger_plate_shake = 2;
        s.anger_plate_hold_sec = 5.0;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("angerPlateEnabled").and_then(|v| v.as_bool()),
            Some(false)
        );
        assert_eq!(
            serialized.get("angerPlateArcsEnabled").and_then(|v| v.as_bool()),
            Some(false)
        );
        assert_eq!(
            serialized.get("angerPlateFollowAnger").and_then(|v| v.as_bool()),
            Some(false)
        );
        assert_eq!(
            serialized.get("angerPlateOffsetX").and_then(|v| v.as_f64()),
            Some(0.25f32 as f64)
        );
        assert_eq!(
            serialized.get("angerPlateOffsetY").and_then(|v| v.as_f64()),
            Some(-0.1f32 as f64)
        );
        assert_eq!(
            serialized.get("angerPlateScale").and_then(|v| v.as_f64()),
            Some(1.35f32 as f64)
        );
        assert_eq!(
            serialized.get("angerPlateShake").and_then(|v| v.as_u64()),
            Some(2)
        );
        assert_eq!(
            serialized.get("angerPlateHoldSec").and_then(|v| v.as_f64()),
            Some(5.0f32 as f64)
        );

        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(!round_tripped.anger_plate_enabled);
        assert!(!round_tripped.anger_plate_arcs_enabled);
        assert!(!round_tripped.anger_plate_follow_anger);
        assert_eq!(round_tripped.anger_plate_offset_x, 0.25);
        assert_eq!(round_tripped.anger_plate_offset_y, -0.1);
        assert_eq!(round_tripped.anger_plate_scale, 1.35);
        assert_eq!(round_tripped.anger_plate_shake, 2);
        assert_eq!(round_tripped.anger_plate_hold_sec, 5.0);
    }

    /// Round 66: one bad offset field must not cost the rest of the settings; the range is ±0.50,
    /// the grid 0.01, and a non-number is 0.
    #[test]
    fn anger_plate_offsets_fall_back_per_field_and_snap_to_the_grid() {
        // Start from a complete, valid settings object, then hand-edit only the two offsets — which
        // is exactly what a `settings.json` round-trip does.
        let mut value = serde_json::to_value(AppSettings::default()).expect("default should serialize");
        value["angerPlateOffsetX"] = serde_json::Value::Null;
        value["angerPlateOffsetY"] = serde_json::Value::String("abc".into());
        value["angerPlateScale"] = serde_json::json!(1.2);
        value["angerPlateEnabled"] = serde_json::json!(false);
        let parsed: AppSettings =
            serde_json::from_value(value).expect("one bad offset must not fail the file");
        assert_eq!(parsed.anger_plate_offset_x, 0.0);
        assert_eq!(parsed.anger_plate_offset_y, 0.0);
        assert_eq!(parsed.anger_plate_scale, 1.2);
        assert!(!parsed.anger_plate_enabled);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateOffsetX"] = serde_json::json!(9.0);
        value["angerPlateOffsetY"] = serde_json::json!(-9.0);
        let out_of_range: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(out_of_range.anger_plate_offset_x, 0.5);
        assert_eq!(out_of_range.anger_plate_offset_y, -0.5);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateOffsetX"] = serde_json::json!(0.126);
        value["angerPlateOffsetY"] = serde_json::json!(-0.004);
        let grid: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(grid.anger_plate_offset_x, 0.13);
        assert_eq!(grid.anger_plate_offset_y, 0.0);
    }

    /// Round 76: `angerPlateFollowAnger` is on by default, round-trips, and a wrong type costs only
    /// this one field (it reads as on) instead of failing the file.
    #[test]
    fn anger_plate_follow_anger_defaults_true_and_tolerates_bad_types() {
        assert!(default_anger_plate_follow_anger());
        assert!(AppSettings::default().anger_plate_follow_anger);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateFollowAnger"] = serde_json::Value::String("off".into());
        value["angerPlateScale"] = serde_json::json!(1.2);
        let parsed: AppSettings = serde_json::from_value(value).expect("bad bool must not fail the file");
        assert!(parsed.anger_plate_follow_anger);
        assert_eq!(parsed.anger_plate_scale, 1.2);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateFollowAnger"] = serde_json::json!(false);
        let off: AppSettings = serde_json::from_value(value).unwrap();
        assert!(!off.anger_plate_follow_anger);
    }

    /// Round 85: `angerPlateLevelBadge` is on by default, round-trips, and a wrong type costs only
    /// this one field (it reads as on) instead of failing the file.
    #[test]
    fn anger_plate_level_badge_defaults_true_and_tolerates_bad_types() {
        assert!(default_anger_plate_level_badge());
        assert!(AppSettings::default().anger_plate_level_badge);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateLevelBadge"] = serde_json::Value::String("off".into());
        value["angerPlateScale"] = serde_json::json!(1.2);
        let parsed: AppSettings = serde_json::from_value(value).expect("bad bool must not fail the file");
        assert!(parsed.anger_plate_level_badge);
        assert_eq!(parsed.anger_plate_scale, 1.2);

        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value["angerPlateLevelBadge"] = serde_json::json!(false);
        let off: AppSettings = serde_json::from_value(value).unwrap();
        assert!(!off.anger_plate_level_badge);
    }

    /// The hold's whole contract: three tiers, 3.0 by default, and a value that is not one of them
    /// lands on 3.0 rather than on the nearest edge or on the raw number.
    #[test]
    fn anger_plate_hold_sec_snaps_to_the_three_tiers_and_falls_back_to_three() {
        assert_eq!(default_anger_plate_hold_sec(), 3.0);
        assert_eq!(ANGER_PLATE_HOLD_TIERS, [2.0, 3.0, 5.0]);

        // The three tiers pass through untouched.
        for tier in ANGER_PLATE_HOLD_TIERS {
            assert_eq!(normalize_anger_plate_hold_sec(tier), tier);
        }
        // Inside the range but not a tier: the nearest one.
        assert_eq!(normalize_anger_plate_hold_sec(2.1), 2.0);
        assert_eq!(normalize_anger_plate_hold_sec(2.9), 3.0);
        assert_eq!(normalize_anger_plate_hold_sec(3.9), 3.0);
        assert_eq!(normalize_anger_plate_hold_sec(4.1), 5.0);
        // Out of range, or not a number at all: 3.0, i.e. the default — never the nearest edge.
        for bad in [1.0, 9.0, 0.0, -3.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert_eq!(
                normalize_anger_plate_hold_sec(bad),
                3.0,
                "非法值 {bad} 没有落到默认的 3.0"
            );
        }

        // And the same through the wire: a `null` (the one a hand-edited file can hold) is 3.0
        // without taking the rest of the file down with it — that is what the field's own
        // deserializer is for.
        let mut base = AppSettings::default();
        base.scale = 0.47;
        for raw in [
            serde_json::json!(null),
            serde_json::json!("3"),
            serde_json::json!(true),
            serde_json::json!({ "x": 1 }),
            serde_json::json!([]),
        ] {
            let mut wire = serde_json::to_value(&base).expect("default should serialize");
            wire["angerPlateHoldSec"] = raw.clone();
            let parsed: AppSettings = serde_json::from_value(wire)
                .unwrap_or_else(|e| panic!("{raw} 让整个文件解析失败：{e}"));
            assert_eq!(parsed.anger_plate_hold_sec, 3.0, "{raw} 没有落到 3.0");
            assert_eq!(parsed.scale, 0.47, "{raw} 把别的设置一起吃掉了");
        }
        // A number in the file is normalized on load, not just snapped on write.
        for (raw, want) in [
            (serde_json::json!(4.2), 5.0f32),
            (serde_json::json!(2.5), 2.0),
            (serde_json::json!(9), 3.0),
            (serde_json::json!(5), 5.0),
        ] {
            let mut wire = serde_json::to_value(&base).expect("default should serialize");
            wire["angerPlateHoldSec"] = raw.clone();
            let parsed: AppSettings =
                serde_json::from_value(wire).unwrap_or_else(|e| panic!("{raw} 解析失败：{e}"));
            assert_eq!(parsed.anger_plate_hold_sec, want, "{raw} 没有归到 {want}");
        }
        // …and a file that simply does not have the key keeps every other preference.
        let mut wire = serde_json::to_value(&base).expect("default should serialize");
        wire.as_object_mut()
            .expect("settings are an object")
            .remove("angerPlateHoldSec");
        let parsed: AppSettings = serde_json::from_value(wire).expect("a legacy file should parse");
        assert_eq!(parsed.anger_plate_hold_sec, 3.0);
        assert_eq!(parsed.scale, 0.47);
    }

    /// The other two plate settings get the hold's protection: a hand-edited `null` (or any wrong
    /// type) costs that one value, not every preference in the file; numbers outside the menu are
    /// pulled back to what the menu can express.
    #[test]
    fn anger_plate_scale_and_shake_fall_back_without_resetting_the_file() {
        // Helpers follow the frontend (`clampAngerPlateScale` / `clampAngerPlateShake`).
        assert_eq!(default_anger_plate_scale(), 1.0);
        assert_eq!(default_anger_plate_shake(), 1);
        assert_eq!(normalize_anger_plate_scale(0.5), 0.8);
        assert_eq!(normalize_anger_plate_scale(9.0), 1.4);
        assert_eq!(normalize_anger_plate_scale(1.234), 1.23);
        assert_eq!(normalize_anger_plate_scale(1.35), 1.35);
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert_eq!(normalize_anger_plate_scale(bad), 1.0, "非法尺寸 {bad}");
        }
        assert_eq!(normalize_anger_plate_shake(0.0), 0);
        assert_eq!(normalize_anger_plate_shake(2.0), 2);
        assert_eq!(normalize_anger_plate_shake(1.6), 2);
        for bad in [5.0, -1.0, 2.5, f64::NAN, f64::INFINITY] {
            assert_eq!(normalize_anger_plate_shake(bad), 1, "非法强度 {bad}");
        }

        // Through the wire: junk lands on the defaults and leaves the rest of the file alone.
        let mut base = AppSettings::default();
        base.scale = 0.47;
        for raw in [
            serde_json::json!(null),
            serde_json::json!("1.2"),
            serde_json::json!(true),
            serde_json::json!({ "x": 1 }),
            serde_json::json!([]),
        ] {
            let mut wire = serde_json::to_value(&base).expect("default should serialize");
            wire["angerPlateScale"] = raw.clone();
            wire["angerPlateShake"] = raw.clone();
            let parsed: AppSettings = serde_json::from_value(wire)
                .unwrap_or_else(|e| panic!("{raw} 让整个文件解析失败：{e}"));
            assert_eq!(parsed.anger_plate_scale, 1.0, "{raw} 没有落到默认尺寸");
            assert_eq!(parsed.anger_plate_shake, 1, "{raw} 没有落到默认强度");
            assert_eq!(parsed.scale, 0.47, "{raw} 把别的设置一起吃掉了");
        }

        // Numbers are normalized on load, not just snapped on write.
        for (raw, want) in [
            (serde_json::json!(0.5), 0.8f32),
            (serde_json::json!(9), 1.4),
            (serde_json::json!(1.234), 1.23),
        ] {
            let mut wire = serde_json::to_value(&base).expect("default should serialize");
            wire["angerPlateScale"] = raw.clone();
            let parsed: AppSettings =
                serde_json::from_value(wire).unwrap_or_else(|e| panic!("{raw} 解析失败：{e}"));
            assert_eq!(parsed.anger_plate_scale, want, "{raw} 没有归到 {want}");
        }
        for (raw, want) in [
            (serde_json::json!(0), 0u8),
            (serde_json::json!(2), 2),
            (serde_json::json!(5), 1),
            (serde_json::json!(-1), 1),
            (serde_json::json!(1.6), 2),
        ] {
            let mut wire = serde_json::to_value(&base).expect("default should serialize");
            wire["angerPlateShake"] = raw.clone();
            let parsed: AppSettings =
                serde_json::from_value(wire).unwrap_or_else(|e| panic!("{raw} 解析失败：{e}"));
            assert_eq!(parsed.anger_plate_shake, want, "{raw} 没有归到 {want}");
        }

        // A file that simply does not have the keys keeps every other preference.
        let mut wire = serde_json::to_value(&base).expect("default should serialize");
        {
            let object = wire.as_object_mut().expect("settings are an object");
            object.remove("angerPlateScale");
            object.remove("angerPlateShake");
        }
        let parsed: AppSettings = serde_json::from_value(wire).expect("a legacy file should parse");
        assert_eq!(parsed.anger_plate_scale, 1.0);
        assert_eq!(parsed.anger_plate_shake, 1);
        assert_eq!(parsed.scale, 0.47);
    }

    #[test]
    fn fps_cap_normalizes_auto_uncapped_60_and_30_modes() {
        assert_eq!(default_fps_cap(), 0);
        assert_eq!(normalize_fps_cap(0), 0);
        assert_eq!(normalize_fps_cap(FPS_CAP_UNCAPPED), FPS_CAP_UNCAPPED);
        assert_eq!(normalize_fps_cap(60), 60);
        assert_eq!(normalize_fps_cap(30), 30);
        assert_eq!(normalize_fps_cap(120), 0);
        assert_eq!(normalize_fps_cap(45), 0);
    }

    #[test]
    fn live_capture_defaults_normalize_and_round_trip() {
        // Legacy JSON missing liveCapture* fields deserializes with safe defaults
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(!parsed.live_capture_enabled);
        assert_eq!(parsed.live_chroma_color, "blue");
        assert!(!parsed.live_hide_pet);

        // Normalization accepts blue / green / magenta case-insensitively and defaults to blue
        assert_eq!(normalize_live_chroma_color("blue"), "blue");
        assert_eq!(normalize_live_chroma_color(" GREEN "), "green");
        assert_eq!(normalize_live_chroma_color("MaGeNtA"), "magenta");
        assert_eq!(normalize_live_chroma_color("red"), "blue");
        assert_eq!(normalize_live_chroma_color(""), "blue");

        // CamelCase round-trip
        let mut s = AppSettings::default();
        s.live_capture_enabled = true;
        s.live_chroma_color = normalize_live_chroma_color("MAGENTA");
        s.live_hide_pet = true;

        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("liveCaptureEnabled").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(
            serialized.get("liveChromaColor").and_then(|v| v.as_str()),
            Some("magenta")
        );
        assert_eq!(
            serialized.get("liveHidePet").and_then(|v| v.as_bool()),
            Some(true)
        );

        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.live_capture_enabled);
        assert_eq!(round_tripped.live_chroma_color, "magenta");
        assert!(round_tripped.live_hide_pet);
    }

    #[test]
    fn opacity_defaults_normalize_and_round_trip() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!((parsed.opacity - 1.0).abs() < 1e-6);

        assert!((normalize_opacity(0.65) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(65.0) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(0.05) - 0.20).abs() < 1e-6);
        assert!((normalize_opacity(1.8) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(150.0) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(f64::NAN) - 1.0).abs() < 1e-6);

        let mut s = AppSettings::default();
        s.opacity = normalize_opacity(0.55);
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(serialized.get("opacity").and_then(|v| v.as_f64()), Some(0.55));
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!((round_tripped.opacity - 0.55).abs() < 1e-6);
    }

    #[test]
    fn sound_volume_and_mute_defaults_normalize_and_round_trip() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!((parsed.sound_volume - 1.0).abs() < 1e-6);
        assert!(!parsed.sound_muted);
        assert!(!parsed.idle_purr_enabled);

        assert!((normalize_sound_volume(0.0) - 0.0).abs() < 1e-6);
        assert!((normalize_sound_volume(0.65) - 0.65).abs() < 1e-6);
        assert!((normalize_sound_volume(65.0) - 0.65).abs() < 1e-6);
        assert!((normalize_sound_volume(-0.2) - 0.0).abs() < 1e-6);
        assert!((normalize_sound_volume(1.8) - 1.0).abs() < 1e-6);
        assert!((normalize_sound_volume(150.0) - 1.0).abs() < 1e-6);
        assert!((normalize_sound_volume(f64::NAN) - 1.0).abs() < 1e-6);

        let mut s = AppSettings::default();
        assert!(!s.idle_purr_enabled);
        s.idle_purr_enabled = true;
        s.sound_volume = normalize_sound_volume(0.42);
        s.sound_muted = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(serialized.get("idlePurrEnabled").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(serialized.get("soundVolume").and_then(|v| v.as_f64()), Some(0.42));
        assert_eq!(serialized.get("soundMuted").and_then(|v| v.as_bool()), Some(true));
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.idle_purr_enabled);
        assert!((round_tripped.sound_volume - 0.42).abs() < 1e-6);
        assert!(round_tripped.sound_muted);
    }

    #[test]
    fn layout_98_and_yield_on_fullscreen_round_trip() {
        assert_eq!(normalize_keyboard_layout("65"), "65");
        assert_eq!(normalize_keyboard_layout("98"), "98");
        assert_eq!(normalize_keyboard_layout(" 98 "), "98");
        assert_eq!(normalize_keyboard_layout("108"), "108");
        assert_eq!(normalize_keyboard_layout("unknown"), "65");

        let mut s = AppSettings::default();
        assert!(!s.yield_on_fullscreen);
        s.keyboard_layout = normalize_keyboard_layout("98");
        s.yield_on_fullscreen = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("keyboardLayout").and_then(|v| v.as_str()),
            Some("98")
        );
        assert_eq!(
            serialized.get("yieldOnFullscreen").and_then(|v| v.as_bool()),
            Some(true)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert_eq!(round_tripped.keyboard_layout, "98");
        assert!(round_tripped.yield_on_fullscreen);
    }

    #[test]
    fn autostart_admin_defaults_false_and_round_trips() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": true
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(parsed.autostart);
        assert!(!parsed.autostart_admin);

        let mut s = AppSettings::default();
        assert!(s.autostart);
        assert!(!s.autostart_admin);
        // Existing user settings.json with explicit autostart=false must stay false across upgrades
        let existing_off = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed_off: AppSettings =
            serde_json::from_str(existing_off).expect("existing off json should parse");
        assert!(!parsed_off.autostart);
        s.autostart = true;
        s.autostart_admin = true;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("autostartAdmin").and_then(|v| v.as_bool()),
            Some(true)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.autostart);
        assert!(round_tripped.autostart_admin);
    }

    #[test]
    fn treat_flavor_and_fed_count_defaults_and_round_trip() {
        assert_eq!(normalize_treat_flavor("tuna"), "tuna");
        assert_eq!(normalize_treat_flavor("CHICKEN"), "chicken");
        assert_eq!(normalize_treat_flavor(" salmon "), "salmon");
        assert_eq!(normalize_treat_flavor("bonito"), "bonito");
        assert_eq!(normalize_treat_flavor("lobster"), "lobster");
        assert_eq!(normalize_treat_flavor(" LOBSTER "), "lobster");
        assert_eq!(normalize_treat_flavor("invalid"), "tuna");

        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.treat_flavor, "tuna");
        assert_eq!(parsed.treat_fed_count, 0);

        let mut s = AppSettings::default();
        s.treat_flavor = normalize_treat_flavor("salmon");
        s.treat_fed_count = 7;
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("treatFlavor").and_then(|v| v.as_str()),
            Some("salmon")
        );
        assert_eq!(
            serialized.get("treatFedCount").and_then(|v| v.as_u64()),
            Some(7)
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert_eq!(round_tripped.treat_flavor, "salmon");
        assert_eq!(round_tripped.treat_fed_count, 7);
    }

    #[test]
    fn lao_wu_handover_defaults_true_and_round_trips() {
        let fresh = AppSettings::default();
        assert!(fresh.lao_wu_handover);
        let mut legacy = serde_json::to_value(fresh).unwrap();
        legacy.as_object_mut().unwrap().remove("laoWuHandover");
        legacy["scale"] = serde_json::json!(0.8);
        for previous in [None, Some(false), Some(true)] {
            if let Some(previous) = previous {
                legacy["switchAnimation"] = serde_json::json!(previous);
            }
            let mut settings: AppSettings = serde_json::from_value(legacy.clone()).unwrap();
            assert!(settings.lao_wu_handover);
            for chosen in [false, true] {
                settings.lao_wu_handover = chosen;
                let saved = serde_json::to_value(&settings).unwrap();
                assert_eq!(saved["laoWuHandover"].as_bool(), Some(chosen));
                assert_eq!(
                    saved.get("switchAnimation").and_then(|v| v.as_bool()),
                    None
                );
                settings = serde_json::from_value(saved).unwrap();
                assert_eq!(settings.lao_wu_handover, chosen);
                assert_eq!(settings.scale, 0.8);
            }
        }
    }

    #[test]
    fn pause_hotkey_normalizes_parses_and_round_trips() {
        assert_eq!(default_pause_hotkey(), "Alt+Shift+P");
        assert_eq!(normalize_pause_hotkey("shift+alt+p"), "Alt+Shift+P");
        assert_eq!(normalize_pause_hotkey("ctrl + alt + KeyH"), "Ctrl+Alt+H");
        assert_eq!(normalize_pause_hotkey("f9"), "F9");
        assert_eq!(normalize_pause_hotkey("a"), "");
        assert_eq!(normalize_pause_hotkey("off"), "");
        assert_eq!(normalize_pause_hotkey(""), "");
        assert_eq!(parse_pause_hotkey_vk("Alt+Shift+P"), Some((false, true, true, 0x50)));
        assert_eq!(parse_pause_hotkey_vk("Ctrl+F9"), Some((true, false, false, 0x78)));
        assert_eq!(parse_pause_hotkey_vk(""), None);

        let mut s = AppSettings::default();
        assert_eq!(s.pause_hotkey, "Alt+Shift+P");
        s.pause_hotkey = normalize_pause_hotkey("ctrl+shift+k");
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["pauseHotkey"].as_str(), Some("Ctrl+Shift+K"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.pause_hotkey, "Ctrl+Shift+K");
    }

    #[test]
    fn desktop_hud_mode_and_hotkey_default_normalize_and_round_trip() {
        assert_eq!(default_desktop_hud_mode(), "auto");
        assert_eq!(normalize_desktop_hud_mode("auto"), "auto");
        assert_eq!(normalize_desktop_hud_mode(" ALWAYS "), "always");
        assert_eq!(normalize_desktop_hud_mode("hidden"), "hidden");
        assert_eq!(normalize_desktop_hud_mode("weird"), "auto");
        assert_eq!(default_hud_hotkey(), "Alt+Shift+H");
        assert_eq!(normalize_pause_hotkey("shift+alt+h"), "Alt+Shift+H");

        let mut s = AppSettings::default();
        assert_eq!(s.desktop_hud_mode, "auto");
        assert_eq!(s.hud_hotkey, "Alt+Shift+H");
        s.desktop_hud_mode = normalize_desktop_hud_mode("hidden");
        s.hud_hotkey = normalize_pause_hotkey("ctrl+alt+h");
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["desktopHudMode"].as_str(), Some("hidden"));
        assert_eq!(saved["hudHotkey"].as_str(), Some("Ctrl+Alt+H"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.desktop_hud_mode, "hidden");
        assert_eq!(back.hud_hotkey, "Ctrl+Alt+H");
    }

    #[test]
    fn eye_gaze_mode_defaults_screen_and_round_trips() {
        assert_eq!(default_eye_gaze_mode(), "screen");
        assert_eq!(normalize_eye_gaze_mode("window"), "window");
        assert_eq!(normalize_eye_gaze_mode(" WINDOW "), "window");
        assert_eq!(normalize_eye_gaze_mode("screen"), "screen");
        assert_eq!(normalize_eye_gaze_mode("unknown"), "screen");

        let mut s = AppSettings::default();
        assert_eq!(s.eye_gaze_mode, "screen");
        s.eye_gaze_mode = normalize_eye_gaze_mode("window");
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["eyeGazeMode"].as_str(), Some("window"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.eye_gaze_mode, "window");
    }

    #[test]
    fn default_keyboard_layout_uses_macbook_on_macos() {
        let expected = if cfg!(feature = "layout-108") {
            "108"
        } else if cfg!(target_os = "macos") {
            "macbook"
        } else {
            "65"
        };
        assert_eq!(default_keyboard_layout(), expected);
        assert_eq!(AppSettings::default().keyboard_layout, expected);
    }

    #[test]
    fn name_tag_normalizes_and_round_trips() {
        assert_eq!(default_collar_color(), "none");
        assert_eq!(default_name_tag_material(), "silver");
        assert_eq!(default_cat_tag_name("black"), "Kuro");
        assert_eq!(default_cat_tag_name("ragdoll"), "朵朵");
        assert_eq!(default_cat_tag_name("orange-tabby"), "大橘");
        assert_eq!(default_cat_tag_name("calico"), "花卷");
        assert_eq!(default_cat_tag_name("tuxedo"), "奥利奥");
        assert_eq!(default_cat_tag_name("siamese"), "煤球");
        assert_eq!(default_cat_tag_name("dafeiyu"), "");
        assert_eq!(default_cat_tag_name_for_locale("black", "en-US"), "Kuro");
        assert_eq!(default_cat_tag_name_for_locale("ragdoll", "en-US"), "Latte");
        assert_eq!(default_cat_tag_name_for_locale("orange-tabby", "en-US"), "Mango");
        assert_eq!(default_cat_tag_name_for_locale("calico", "en-US"), "Mochi");
        assert_eq!(default_cat_tag_name_for_locale("tuxedo", "ja-JP"), "Oreo");
        assert_eq!(default_cat_tag_name_for_locale("siamese", "de-DE"), "Mocha");
        assert_eq!(default_cat_tag_name_for_locale("ragdoll", "zh-TW"), "朵朵");
        assert_eq!(default_cat_tag_name_for_locale("dafeiyu", "en-US"), "");
        assert_eq!(normalize_name_tag_text("  小煤球  "), "小煤球");
        assert_eq!(normalize_name_tag_text("  Kuro   Cat  "), "Kuro Cat");
        assert_eq!(normalize_name_tag_text("一二三四五六七八九十"), "一二三四五六七八");
        assert_eq!(normalize_name_tag_material(" GOLD "), "gold");
        assert_eq!(normalize_name_tag_material("crimson"), "crimson");
        assert_eq!(normalize_name_tag_material("unknown"), "silver");

        let mut s = AppSettings::default();
        assert_eq!(s.collar_color, "none");
        assert!(s.cat_name_tags.is_empty());
        s.cat_name_tags.insert(
            "black".to_string(),
            CatNameTagEntry {
                hidden: true,
                name: normalize_name_tag_text(" Kuro "),
                material: normalize_name_tag_material("silver"),
            },
        );
        s.cat_name_tags.insert(
            "ragdoll".to_string(),
            CatNameTagEntry {
                hidden: false,
                name: normalize_name_tag_text(" 朵朵 "),
                material: normalize_name_tag_material("rose"),
            },
        );
        s.cat_name_tags.insert(
            "dafeiyu".to_string(),
            CatNameTagEntry {
                hidden: false,
                name: "ignored".to_string(),
                material: "gold".to_string(),
            },
        );
        s.cat_name_tags = normalize_cat_name_tags(s.cat_name_tags);
        assert!(!s.cat_name_tags.contains_key("dafeiyu"));
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["catNameTags"]["black"]["name"].as_str(), Some("Kuro"));
        assert_eq!(saved["catNameTags"]["ragdoll"]["material"].as_str(), Some("rose"));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert!(back.cat_name_tags["black"].hidden);
        let legacy: CatNameTagEntry = serde_json::from_str(r#"{"name":"Kuro"}"#).unwrap();
        assert!(!legacy.hidden);
        assert_eq!(back.cat_name_tags.get("black").unwrap().name, "Kuro");
        assert_eq!(back.cat_name_tags.get("ragdoll").unwrap().material, "rose");
    }

    #[test]
    fn hover_fade_mode_normalizes_and_defaults_to_off() {
        assert_eq!(default_hover_fade_mode(), "off");
        assert_eq!(normalize_hover_fade_mode("ctrl"), "ctrl");
        assert_eq!(normalize_hover_fade_mode(" CTRL "), "ctrl");
        assert_eq!(normalize_hover_fade_mode("locked"), "locked");
        assert_eq!(normalize_hover_fade_mode("LOCKED"), "locked");
        assert_eq!(normalize_hover_fade_mode("off"), "off");
        assert_eq!(normalize_hover_fade_mode("invalid"), "off");
        assert_eq!(normalize_hover_fade_mode(""), "off");

        let s = AppSettings::default();
        assert_eq!(s.hover_fade_mode, "off");
        let mut json_val = serde_json::to_value(&s).unwrap();
        assert_eq!(json_val["hoverFadeMode"].as_str(), Some("off"));
        json_val.as_object_mut().unwrap().remove("hoverFadeMode");
        let legacy: AppSettings = serde_json::from_value(json_val).unwrap();
        assert_eq!(legacy.hover_fade_mode, "off");
    }

    #[test]
    fn obs_eye_anchor_normalizes_aliases_and_defaults_to_center() {
        assert_eq!(default_obs_eye_anchor(), "center");
        assert_eq!(normalize_obs_eye_anchor("bottom-left"), "bottom-left");
        assert_eq!(normalize_obs_eye_anchor(" BL "), "bottom-left");
        assert_eq!(normalize_obs_eye_anchor("bottom_right"), "bottom-right");
        assert_eq!(normalize_obs_eye_anchor("top left"), "top-left");
        assert_eq!(normalize_obs_eye_anchor("TR"), "top-right");
        assert_eq!(normalize_obs_eye_anchor("left"), "left");
        assert_eq!(normalize_obs_eye_anchor("right"), "right");
        assert_eq!(normalize_obs_eye_anchor("top"), "top");
        assert_eq!(normalize_obs_eye_anchor("bottom"), "bottom");
        assert_eq!(normalize_obs_eye_anchor("invalid"), "center");

        let s = AppSettings::default();
        assert_eq!(s.obs_eye_anchor, "center");
        let mut json_val = serde_json::to_value(&s).unwrap();
        assert_eq!(json_val["obsEyeAnchor"].as_str(), Some("center"));
        json_val.as_object_mut().unwrap().remove("obsEyeAnchor");
        let legacy: AppSettings = serde_json::from_value(json_val).unwrap();
        assert_eq!(legacy.obs_eye_anchor, "center");
    }

    // --- Anger plate content overrides (plan-01 task A) -----------------------------------------

    fn anger_content_line(text: &str) -> AngerPlateLineSettings {
        AngerPlateLineSettings {
            text: text.to_string(),
            fill_solid: "#FFFFFF".to_string(),
            edge: "#1B0833".to_string(),
            hard_edge: "#7C3AED".to_string(),
            glow: "#D946EF".to_string(),
            extrude_from: "#160628".to_string(),
            extrude_to: "#3B0764".to_string(),
        }
    }

    #[test]
    fn anger_plate_content_defaults_to_version_one_and_empty_overrides() {
        // A settings.json written before this feature existed: no angerPlateContent key at all.
        let legacy = r#"{"scale":0.47,"alwaysOnTop":true,"clickThroughLocked":false,"showKeyBubbles":true,"soundEnabled":true}"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.anger_plate_content.version, 1);
        assert!(
            parsed.anger_plate_content.lines_by_locale.is_empty(),
            "缺省不能把默认行实体化进配置"
        );
        assert_eq!(parsed.anger_plate_content, AngerPlateContentSettings::default());
        assert_eq!(parsed.scale, 0.47, "内容缺省不能动其他设置");
    }

    #[test]
    fn anger_plate_content_ignores_unknown_fields_and_preserves_future_version() {
        let json = r##"{
            "version": 999,
            "futureField": {"anything": true},
            "linesByLocale": {"zh-CN": [{
                "text": "LINE", "fillSolid": "#FFFFFF", "edge": "#1B0833",
                "hardEdge": "#7C3AED", "glow": "#D946EF",
                "extrudeFrom": "#160628", "extrudeTo": "#3B0764",
                "someFutureColor": "#000000"
            }], "xx-XX": []}
        }"##;
        let content: AngerPlateContentSettings =
            serde_json::from_str(json).expect("unknown fields are ignored");
        assert_eq!(content.version, 999, "未来的 version 必须原样保留");
        assert_eq!(content.lines_by_locale["zh-CN"][0].text, "LINE");
        assert!(
            content.lines_by_locale.contains_key("xx-XX"),
            "未知 locale 不丢"
        );
    }

    #[test]
    fn anger_plate_content_unreadable_shapes_fall_back_without_touching_other_settings() {
        let base = r#""x":null,"y":null,"scale":0.47,"alwaysOnTop":true,"clickThroughLocked":false,"showKeyBubbles":true,"soundEnabled":true"#;
        for bad in ["\"nope\"", "null", "123", "[]"] {
            let json = format!(r#"{{{base},"angerPlateContent":{bad}}}"#);
            let parsed: AppSettings =
                serde_json::from_str(&json).expect("bad content must not fail the file");
            assert_eq!(
                parsed.anger_plate_content,
                AngerPlateContentSettings::default(),
                "{bad}"
            );
            assert_eq!(parsed.scale, 0.47, "{bad}: 其他设置被连坐");
        }
        // A row of the wrong shape also degrades the whole block, not the file.
        let json = format!(
            r#"{{{base},"angerPlateContent":{{"version":1,"linesByLocale":{{"zh-CN":[{{"text":7}}]}}}}}}"#
        );
        let parsed: AppSettings =
            serde_json::from_str(&json).expect("broken row must not fail the file");
        assert_eq!(parsed.anger_plate_content, AngerPlateContentSettings::default());
    }

    #[test]
    fn anger_plate_content_validation_rejects_counts_text_and_colours() {
        let two: Vec<_> = (0..2).map(|i| anger_content_line(&format!("L{i}"))).collect();
        assert!(anger_plate_locale_problem(&two)
            .expect("2 rows must be rejected")
            .contains("line count 2"));
        let nine: Vec<_> = (0..9).map(|i| anger_content_line(&format!("L{i}"))).collect();
        assert!(anger_plate_locale_problem(&nine)
            .expect("9 rows must be rejected")
            .contains("line count 9"));
        let valid: Vec<_> = (0..3).map(|i| anger_content_line(&format!("L{i}"))).collect();
        assert_eq!(anger_plate_locale_problem(&valid), None);
        assert_eq!(anger_plate_content_problem(&AngerPlateContentSettings::default()), None);

        // Code points, not UTF-16 units: 16 CJK chars pass, 17 do not.
        let mut line = anger_content_line(&"字".repeat(16));
        assert_eq!(anger_plate_line_problem(&line), None);
        line.text = "字".repeat(17);
        let problem = anger_plate_line_problem(&line).expect("17 code points must be rejected");
        assert!(problem.contains("17 code points"), "{problem}");
        line.text = "   ".to_string();
        assert!(anger_plate_line_problem(&line)
            .expect("blank text must be rejected")
            .contains("empty"));

        // An invalid HEX is reported at the row level (the frontend substitutes that row).
        let mut line = anger_content_line("OK");
        line.glow = "#12345".to_string();
        let problem = anger_plate_line_problem(&line).expect("bad HEX must be rejected");
        assert!(problem.contains("glow"), "{problem}");

        // Duplicate text is allowed by design.
        let dup = vec![
            anger_content_line("SAME"),
            anger_content_line("SAME"),
            anger_content_line("X"),
        ];
        assert_eq!(anger_plate_locale_problem(&dup), None);

        // Every colour field is checked.
        for field in 0..6 {
            let mut line = anger_content_line("OK");
            match field {
                0 => line.fill_solid = "FFFFFF".to_string(),
                1 => line.edge = "#GGGGGG".to_string(),
                2 => line.hard_edge = "#1234567".to_string(),
                3 => line.glow = "".to_string(),
                4 => line.extrude_from = "red".to_string(),
                _ => line.extrude_to = "#12345".to_string(),
            }
            assert!(anger_plate_line_problem(&line).is_some(), "field {field} not checked");
        }
    }

    #[test]
    fn anger_plate_content_camel_case_round_trips_and_trims_text() {
        let json = r##"{"x":null,"y":null,"scale":0.47,"alwaysOnTop":true,"clickThroughLocked":false,"showKeyBubbles":true,"soundEnabled":true,"angerPlateContent":{"version":1,"linesByLocale":{"en-US":[
            {"text":"  LIMIT  ","fillSolid":"#FFFFFF","edge":"#1B0833","hardEdge":"#7C3AED","glow":"#D946EF","extrudeFrom":"#160628","extrudeTo":"#3B0764"}
        ]}}}"##;
        let parsed: AppSettings = serde_json::from_str(json).expect("parse");
        assert_eq!(
            parsed.anger_plate_content.lines_by_locale["en-US"][0].text, "LIMIT",
            "读取时就该剥掉首尾空白"
        );
        let serialized = serde_json::to_value(&parsed).expect("serialize");
        let line = &serialized["angerPlateContent"]["linesByLocale"]["en-US"][0];
        for key in [
            "text",
            "fillSolid",
            "edge",
            "hardEdge",
            "glow",
            "extrudeFrom",
            "extrudeTo",
        ] {
            assert!(line.get(key).is_some(), "missing {key}");
        }
        assert_eq!(line["hardEdge"], "#7C3AED");
    }
}
