use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// --- The anger plate's three settings (`LOCAL_FORK.md` #23) -------------------------------------
//
// They are plain `AppSettings` fields on purpose: the pet window, the OBS overlay and the menu all
// already read `kuro-settings`, so the plate needs no new command, no new event and no new file
// format. `serde(default = "…")` on each one is what lets a `settings.json` written by an older
// build (which has no `angerPlate*` keys at all) load without touching it.

/// The plate is on out of the box — it is a feature the owner chose, not an experiment.
pub fn default_anger_plate_enabled() -> bool {
    true
}

/// Round 65: the edge-leak arcs are on out of the box too; `false` only stops the overlay painting
/// them (the plate itself, its bake and its visibility are untouched).
pub fn default_anger_plate_arcs_enabled() -> bool {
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
pub fn default_anger_plate_follow_anger() -> bool {
    true
}

pub fn deserialize_anger_plate_follow_anger<'de, D>(deserializer: D) -> Result<bool, D::Error>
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
pub fn default_anger_plate_level_badge() -> bool {
    true
}

pub fn deserialize_anger_plate_level_badge<'de, D>(deserializer: D) -> Result<bool, D::Error>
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
pub fn default_anger_plate_offset() -> f32 {
    0.0
}

/// Input range of both offsets (`ANGER_PLATE_OFFSET_RANGE` in `src/local/angerPlate.ts`). The window
/// may still clamp the *effective* offset on screen; this is only what the menu can express.
const ANGER_PLATE_OFFSET_MIN: f32 = -0.5;
const ANGER_PLATE_OFFSET_MAX: f32 = 0.5;

/// Snap a stored offset onto the menu's 0.01 grid and its ±0.50 range. Anything non-finite (a
/// hand-edited `NaN`) is 0, not a reason to reject the whole settings file.
pub fn normalize_anger_plate_offset(raw: f32) -> f32 {
    if !raw.is_finite() {
        return default_anger_plate_offset();
    }
    let clamped = raw.clamp(ANGER_PLATE_OFFSET_MIN, ANGER_PLATE_OFFSET_MAX);
    (clamped * 100.0).round() / 100.0
}

/// `anger_plate_offset_x/y`'s own deserializer: `null`, a string or a boolean costs this one field
/// (it becomes 0), never the rest of `settings.json` — same protection as the hold's above.
pub fn deserialize_anger_plate_offset<'de, D>(deserializer: D) -> Result<f32, D::Error>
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
pub fn default_anger_plate_scale() -> f32 {
    1.0
}

/// Shake tier: 0 = low, 1 = medium (the shipped look), 2 = high. It only moves the entrance's
/// jitter/overshoot amplitudes; the glyphs and the lifetime are the same at all three.
/// Round 94: **compat only** — the manual intensity row is hidden and no runtime decision reads this
/// field any more. Kept so old settings round-trip.
pub fn default_anger_plate_shake() -> u8 {
    1
}

/// How long the plate **stays** on screen, in seconds — the hold segment only, not the whole
/// lifetime: 220 ms of pop-in and 260 ms of fade-out are hand feel rather than duration and are not
/// settings (`ANGER_PLATE_TIMING` in `src/local/angerPlate.ts`). So 3.0 means 220 + 3000 + 260 =
/// 3.48 s from the first frame to gone, and the menu's tooltip says so in as many words.
pub fn default_anger_plate_hold_sec() -> f32 {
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
pub fn deserialize_anger_plate_hold_sec<'de, D>(deserializer: D) -> Result<f32, D::Error>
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
pub fn normalize_anger_plate_scale(raw: f32) -> f32 {
    if !raw.is_finite() {
        return default_anger_plate_scale();
    }
    let clamped = raw.clamp(ANGER_PLATE_SCALE_MIN, ANGER_PLATE_SCALE_MAX);
    (clamped * 100.0).round() / 100.0
}

/// The shake tier, the way `clampAngerPlateShake` reads it: 0 / 1 / 2 (rounded) or the default.
pub fn normalize_anger_plate_shake(raw: f64) -> u8 {
    let rounded = raw.round();
    if rounded.is_finite() && (0.0..=2.0).contains(&rounded) {
        rounded as u8
    } else {
        default_anger_plate_shake()
    }
}

/// `anger_plate_scale`'s own deserializer, for the same reason as the hold's above: a hand-edited
/// `null` or a wrong type must cost this one setting, not every preference in the file.
pub fn deserialize_anger_plate_scale<'de, D>(deserializer: D) -> Result<f32, D::Error>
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
pub fn deserialize_anger_plate_shake<'de, D>(deserializer: D) -> Result<u8, D::Error>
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
pub fn default_anger_plate_content_version() -> u16 {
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
pub fn deserialize_anger_plate_content<'de, D>(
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


#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppSettings;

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
