use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const ANGER_PLATE_OFFSET_MIN: f32 = -0.5;
const ANGER_PLATE_OFFSET_MAX: f32 = 0.5;
const ANGER_PLATE_SCALE_MIN: f32 = 0.8;
const ANGER_PLATE_SCALE_MAX: f32 = 1.4;
pub const ANGER_PLATE_HOLD_TIERS: [f32; 3] = [2.0, 3.0, 5.0];
pub const ANGER_PLATE_CONTENT_MIN_LINES: usize = 3;
pub const ANGER_PLATE_CONTENT_MAX_LINES: usize = 8;
pub const ANGER_PLATE_TEXT_MAX_CODEPOINTS: usize = 16;

fn de_bool<'de, D: serde::Deserializer<'de>>(d: D, default: bool) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(d)?.as_bool().unwrap_or(default))
}

fn de_f64<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    Ok(serde_json::Value::deserialize(d)?.as_f64().unwrap_or(f64::NAN))
}

fn snap_centi(raw: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if raw.is_finite() { (raw.clamp(min, max) * 100.0).round() / 100.0 } else { fallback }
}

pub fn default_anger_plate_enabled() -> bool { true }
pub fn default_anger_plate_arcs_enabled() -> bool { true }
pub fn default_anger_plate_follow_anger() -> bool { true }
pub fn default_anger_plate_level_badge() -> bool { true }
pub fn default_anger_plate_offset() -> f32 { 0.0 }
pub fn default_anger_plate_scale() -> f32 { 1.0 }
pub fn default_anger_plate_shake() -> u8 { 1 }
pub fn default_anger_plate_hold_sec() -> f32 { 3.0 }
pub fn default_anger_plate_content_version() -> u16 { 1 }

pub fn deserialize_anger_plate_follow_anger<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    de_bool(d, default_anger_plate_follow_anger())
}

pub fn deserialize_anger_plate_level_badge<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    de_bool(d, default_anger_plate_level_badge())
}

pub fn normalize_anger_plate_offset(raw: f32) -> f32 {
    snap_centi(raw, ANGER_PLATE_OFFSET_MIN, ANGER_PLATE_OFFSET_MAX, default_anger_plate_offset())
}

pub fn deserialize_anger_plate_offset<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(normalize_anger_plate_offset(de_f64(d)? as f32))
}

pub fn normalize_anger_plate_hold_sec(raw: f32) -> f32 {
    let [low, _, high] = ANGER_PLATE_HOLD_TIERS;
    if !raw.is_finite() || raw < low || raw > high {
        return default_anger_plate_hold_sec();
    }
    ANGER_PLATE_HOLD_TIERS
        .into_iter()
        .min_by(|a, b| (raw - a).abs().total_cmp(&(raw - b).abs()))
        .unwrap_or_else(default_anger_plate_hold_sec)
}

pub fn deserialize_anger_plate_hold_sec<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(normalize_anger_plate_hold_sec(de_f64(d)? as f32))
}

pub fn normalize_anger_plate_scale(raw: f32) -> f32 {
    snap_centi(raw, ANGER_PLATE_SCALE_MIN, ANGER_PLATE_SCALE_MAX, default_anger_plate_scale())
}

pub fn normalize_anger_plate_shake(raw: f64) -> u8 {
    let rounded = raw.round();
    if rounded.is_finite() && (0.0..=2.0).contains(&rounded) { rounded as u8 } else { default_anger_plate_shake() }
}

pub fn deserialize_anger_plate_scale<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(normalize_anger_plate_scale(de_f64(d)? as f32))
}

pub fn deserialize_anger_plate_shake<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u8, D::Error> {
    Ok(normalize_anger_plate_shake(de_f64(d)?))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AngerPlateLineSettings {
    #[serde(default)] pub text: String,
    #[serde(default)] pub fill_solid: String,
    #[serde(default)] pub edge: String,
    #[serde(default)] pub hard_edge: String,
    #[serde(default)] pub glow: String,
    #[serde(default)] pub extrude_from: String,
    #[serde(default)] pub extrude_to: String,
}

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
        Self { version: default_anger_plate_content_version(), lines_by_locale: BTreeMap::new() }
    }
}

pub fn deserialize_anger_plate_content<'de, D: serde::Deserializer<'de>>(d: D) -> Result<AngerPlateContentSettings, D::Error> {
    Ok(normalize_anger_plate_content(AngerPlateContentSettings::deserialize(d).unwrap_or_default()))
}

pub fn is_anger_plate_hex(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn normalize_anger_plate_content(mut content: AngerPlateContentSettings) -> AngerPlateContentSettings {
    for lines in content.lines_by_locale.values_mut() {
        for line in lines.iter_mut() {
            line.text = line.text.trim().to_string();
        }
    }
    content
}

pub fn anger_plate_line_problem(line: &AngerPlateLineSettings) -> Option<String> {
    let text = line.text.trim();
    if text.is_empty() { return Some("text: empty".into()); }
    let cp = text.chars().count();
    if cp > ANGER_PLATE_TEXT_MAX_CODEPOINTS {
        return Some(format!("text: {cp} code points (max {ANGER_PLATE_TEXT_MAX_CODEPOINTS})"));
    }
    if text.chars().any(char::is_control) { return Some("text: control character".into()); }
    for (name, val) in [
        ("fillSolid", &line.fill_solid), ("edge", &line.edge), ("hardEdge", &line.hard_edge),
        ("glow", &line.glow), ("extrudeFrom", &line.extrude_from), ("extrudeTo", &line.extrude_to),
    ] {
        if !is_anger_plate_hex(val) { return Some(format!("{name}: not #RRGGBB")); }
    }
    None
}

pub fn anger_plate_locale_problem(lines: &[AngerPlateLineSettings]) -> Option<String> {
    let n = lines.len();
    if !(ANGER_PLATE_CONTENT_MIN_LINES..=ANGER_PLATE_CONTENT_MAX_LINES).contains(&n) {
        return Some(format!("line count {n} outside {ANGER_PLATE_CONTENT_MIN_LINES}..={ANGER_PLATE_CONTENT_MAX_LINES}"));
    }
    lines.iter().enumerate().find_map(|(i, l)| anger_plate_line_problem(l).map(|p| format!("line {}: {p}", i + 1)))
}

pub fn anger_plate_content_problem(content: &AngerPlateContentSettings) -> Option<String> {
    content.lines_by_locale.iter().find_map(|(loc, ls)| anger_plate_locale_problem(ls).map(|p| format!("{loc}: {p}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AppSettings;
    use serde_json::{json, Value};

    const LEGACY_JSON: &str = r#"{"x":null,"y":null,"scale":0.47,"alwaysOnTop":true,"clickThroughLocked":false,"showKeyBubbles":true,"soundEnabled":true}"#;

    fn parse_with(patches: &[(&str, Value)]) -> AppSettings {
        let mut base = AppSettings::default();
        base.scale = 0.47;
        let mut wire = serde_json::to_value(&base).expect("serialize");
        for (k, v) in patches { wire[*k] = v.clone(); }
        serde_json::from_value(wire).expect("bad field must not fail settings.json")
    }

    fn anger_content_line(text: &str) -> AngerPlateLineSettings {
        AngerPlateLineSettings {
            text: text.into(), fill_solid: "#FFFFFF".into(), edge: "#1B0833".into(),
            hard_edge: "#7C3AED".into(), glow: "#D946EF".into(),
            extrude_from: "#160628".into(), extrude_to: "#3B0764".into(),
        }
    }

    #[test]
    fn anger_plate_defaults_load_from_legacy_settings_and_round_trip() {
        let parsed: AppSettings = serde_json::from_str(LEGACY_JSON).expect("legacy json");
        let fresh = AppSettings::default();
        for s in [&parsed, &fresh] {
            assert!(s.anger_plate_enabled && s.anger_plate_arcs_enabled && s.anger_plate_follow_anger && s.anger_plate_level_badge);
            assert_eq!((s.anger_plate_offset_x, s.anger_plate_offset_y, s.anger_plate_scale, s.anger_plate_shake, s.anger_plate_hold_sec), (0.0, 0.0, 1.0, 1, 3.0));
        }
        let mut s = AppSettings::default();
        s.anger_plate_enabled = false; s.anger_plate_arcs_enabled = false; s.anger_plate_follow_anger = false;
        s.anger_plate_level_badge = false; s.anger_plate_offset_x = 0.25; s.anger_plate_offset_y = -0.1;
        s.anger_plate_scale = 1.35; s.anger_plate_shake = 2; s.anger_plate_hold_sec = 5.0;
        let wire = serde_json::to_value(&s).expect("serialize");
        assert_eq!(wire["angerPlateEnabled"], false);
        assert_eq!(wire["angerPlateArcsEnabled"], false);
        assert_eq!(wire["angerPlateFollowAnger"], false);
        assert_eq!(wire["angerPlateLevelBadge"], false);
        assert_eq!(wire["angerPlateOffsetX"], json!(0.25f32 as f64));
        assert_eq!(wire["angerPlateOffsetY"], json!(-0.1f32 as f64));
        assert_eq!(wire["angerPlateScale"], json!(1.35f32 as f64));
        assert_eq!(wire["angerPlateShake"], 2);
        assert_eq!(wire["angerPlateHoldSec"], 5.0);
        let rt: AppSettings = serde_json::from_value(wire).expect("round-trip");
        assert!(!rt.anger_plate_enabled && !rt.anger_plate_arcs_enabled && !rt.anger_plate_follow_anger && !rt.anger_plate_level_badge);
        assert_eq!((rt.anger_plate_offset_x, rt.anger_plate_offset_y, rt.anger_plate_scale, rt.anger_plate_shake, rt.anger_plate_hold_sec), (0.25, -0.1, 1.35, 2, 5.0));
    }

    #[test]
    fn anger_plate_scalar_fields_fall_back_and_normalize() {
        assert_eq!(ANGER_PLATE_HOLD_TIERS, [2.0, 3.0, 5.0]);
        for (x, want) in [(2.0, 2.0), (2.1, 2.0), (2.9, 3.0), (3.9, 3.0), (4.1, 5.0), (5.0, 5.0), (1.0, 3.0), (9.0, 3.0), (0.0, 3.0), (-3.0, 3.0), (f32::NAN, 3.0), (f32::INFINITY, 3.0), (f32::NEG_INFINITY, 3.0)] {
            assert_eq!(normalize_anger_plate_hold_sec(x), want, "hold {x}");
        }
        for (x, want) in [(0.5, 0.8), (9.0, 1.4), (1.234, 1.23), (1.35, 1.35), (f32::NAN, 1.0), (f32::INFINITY, 1.0), (f32::NEG_INFINITY, 1.0)] {
            assert_eq!(normalize_anger_plate_scale(x), want, "scale {x}");
        }
        for (x, want) in [(0.0, 0), (2.0, 2), (1.6, 2), (5.0, 1), (-1.0, 1), (2.5, 1), (f64::NAN, 1), (f64::INFINITY, 1)] {
            assert_eq!(normalize_anger_plate_shake(x), want, "shake {x}");
        }
        for bad in [json!(null), json!("bad"), json!(true), json!({"x": 1}), json!([])] {
            let p = parse_with(&[
                ("angerPlateOffsetX", bad.clone()), ("angerPlateOffsetY", bad.clone()),
                ("angerPlateHoldSec", bad.clone()), ("angerPlateScale", bad.clone()),
                ("angerPlateShake", bad.clone()), ("angerPlateFollowAnger", bad.clone()),
                ("angerPlateLevelBadge", bad.clone()), ("angerPlateContent", bad.clone()),
            ]);
            assert_eq!((p.anger_plate_offset_x, p.anger_plate_offset_y, p.anger_plate_hold_sec, p.anger_plate_scale, p.anger_plate_shake), (0.0, 0.0, 3.0, 1.0, 1), "{bad}");
            assert!(p.anger_plate_follow_anger && p.anger_plate_level_badge && p.anger_plate_content == AngerPlateContentSettings::default(), "{bad}");
            assert_eq!(p.scale, 0.47, "{bad} clobbered scale");
        }
        let p = parse_with(&[
            ("angerPlateOffsetX", json!(9.0)), ("angerPlateOffsetY", json!(-9.0)),
            ("angerPlateHoldSec", json!(4.2)), ("angerPlateScale", json!(0.5)),
            ("angerPlateShake", json!(1.6)),
        ]);
        assert_eq!((p.anger_plate_offset_x, p.anger_plate_offset_y, p.anger_plate_hold_sec, p.anger_plate_scale, p.anger_plate_shake), (0.5, -0.5, 5.0, 0.8, 2));
        let g = parse_with(&[("angerPlateOffsetX", json!(0.126)), ("angerPlateOffsetY", json!(-0.004)), ("angerPlateHoldSec", json!(2.5))]);
        assert_eq!((g.anger_plate_offset_x, g.anger_plate_offset_y, g.anger_plate_hold_sec), (0.13, 0.0, 2.0));
        let mut wire = serde_json::to_value(AppSettings { scale: 0.47, ..AppSettings::default() }).unwrap();
        for k in ["angerPlateHoldSec", "angerPlateScale", "angerPlateShake"] { wire.as_object_mut().unwrap().remove(k); }
        let legacy: AppSettings = serde_json::from_value(wire).unwrap();
        assert_eq!((legacy.anger_plate_hold_sec, legacy.anger_plate_scale, legacy.anger_plate_shake, legacy.scale), (3.0, 1.0, 1, 0.47));
    }

    #[test]
    fn anger_plate_content_validation_and_round_trip() {
        let legacy: AppSettings = serde_json::from_str(LEGACY_JSON).unwrap();
        assert_eq!((legacy.anger_plate_content.version, legacy.anger_plate_content.lines_by_locale.len(), legacy.scale), (1, 0, 0.47));

        let future: AngerPlateContentSettings = serde_json::from_str(
            r##"{"version":999,"futureField":true,"linesByLocale":{"zh-CN":[{"text":"LINE","fillSolid":"#FFFFFF","edge":"#1B0833","hardEdge":"#7C3AED","glow":"#D946EF","extrudeFrom":"#160628","extrudeTo":"#3B0764","extra":"#000000"}],"xx-XX":[]}}"##,
        ).unwrap();
        assert_eq!(future.version, 999);
        assert_eq!(future.lines_by_locale["zh-CN"][0].text, "LINE");
        assert!(future.lines_by_locale.contains_key("xx-XX"));

        let broken = parse_with(&[("angerPlateContent", json!({"version":1,"linesByLocale":{"zh-CN":[{"text":7}]}}))]);
        assert_eq!(broken.anger_plate_content, AngerPlateContentSettings::default());

        let rows = |n: usize| (0..n).map(|i| anger_content_line(&format!("L{i}"))).collect::<Vec<_>>();
        assert!(anger_plate_locale_problem(&rows(2)).unwrap().contains("line count 2"));
        assert!(anger_plate_locale_problem(&rows(9)).unwrap().contains("line count 9"));
        assert_eq!(anger_plate_locale_problem(&rows(3)), None);
        assert_eq!(anger_plate_locale_problem(&[anger_content_line("SAME"), anger_content_line("SAME"), anger_content_line("X")]), None);
        assert_eq!(anger_plate_content_problem(&AngerPlateContentSettings::default()), None);
        assert_eq!(anger_plate_line_problem(&anger_content_line(&"字".repeat(16))), None);
        assert!(anger_plate_line_problem(&anger_content_line(&"字".repeat(17))).unwrap().contains("17 code points"));
        assert!(anger_plate_line_problem(&anger_content_line("   ")).unwrap().contains("empty"));
        assert!(anger_plate_line_problem(&AngerPlateLineSettings { glow: "#12345".into(), ..anger_content_line("OK") }).unwrap().contains("glow"));
        for i in 0..6 {
            let mut l = anger_content_line("OK");
            match i {
                0 => l.fill_solid = "FFFFFF".into(), 1 => l.edge = "#GGGGGG".into(), 2 => l.hard_edge = "#1234567".into(),
                3 => l.glow = "".into(), 4 => l.extrude_from = "red".into(), _ => l.extrude_to = "#12345".into(),
            }
            assert!(anger_plate_line_problem(&l).is_some(), "field {i}");
        }

        let trimmed = parse_with(&[("angerPlateContent", json!({"version":1,"linesByLocale":{"en-US":[
            {"text":"  LIMIT  ","fillSolid":"#FFFFFF","edge":"#1B0833","hardEdge":"#7C3AED","glow":"#D946EF","extrudeFrom":"#160628","extrudeTo":"#3B0764"}
        ]}}))]);
        assert_eq!(trimmed.anger_plate_content.lines_by_locale["en-US"][0].text, "LIMIT");
        let wire = serde_json::to_value(&trimmed).unwrap();
        let line = &wire["angerPlateContent"]["linesByLocale"]["en-US"][0];
        for k in ["text", "fillSolid", "edge", "hardEdge", "glow", "extrudeFrom", "extrudeTo"] { assert!(line.get(k).is_some(), "missing {k}"); }
        assert_eq!(line["hardEdge"], "#7C3AED");
    }
}
