//! LOCAL FORK — the keyboard glow's trace file, and a file-based force switch.
//!
//! The plates (`LV.3 MAX!`, `キィイン!!`, `極・限界突破!!`, `ゴゴゴ…`) are not image assets: they are
//! canvases baked at runtime and drawn as sprites. So "did the plate appear?" cannot be answered by
//! looking in `Assets.car` — only by reading the app's own transitions. The packaged webview has no
//! filesystem, and its `console.log` goes nowhere a human can read, so `src/local/keyboardGlow.ts`
//! traces through two commands here instead:
//!
//!   * `glow_trace(line)` appends `ISO8601 line` to `/tmp/kurocat-keyboard-glow.log`. The frontend
//!     only calls it on a transition (a level change, the arc pool being built, a plate's first
//!     appearance, 極限突破, being suppressed) — never per frame.
//!   * `glow_debug_poll()` reads `/tmp/kurocat-glow-force` and answers `null`, `0`–`3`, or
//!     `"burst"`. The frontend polls it on a 500 ms timer and pins the level when it reads one, so a
//!     plate can be looked at on the owner's own machine without shipping a build.
//!
//! Both are deliberately total: a missing log directory, a full disk or a file with garbage in it
//! answers "no" and never panics. A decoration must not be able to take the render loop down.
//!
//! Timestamps are UTC (`...Z`), which is what makes them unambiguous; the owner's wall clock is
//! UTC+8 in the report that quotes the log.
//!
//! See LOCAL_FORK.md for the merge rules.

use std::fs::OpenOptions;
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

/// Where the app writes its glow trace. Fixed on purpose: the owner reads it with `tail -f`.
pub const TRACE_PATH: &str = "/tmp/kurocat-keyboard-glow.log";

/// The force switch. `0`..`3` pins the level, `burst` fires 極限突破 once, absent means normal.
pub const FORCE_PATH: &str = "/tmp/kurocat-glow-force";

/// Rotate the log once it passes this size. The trace is a few dozen lines per typing burst, so
/// this is days of use; the cap is here so a forgotten `tail` cannot fill `/tmp`.
const TRACE_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Appends one line of glow trace, timestamped. Every failure is swallowed: no file, no `/tmp`
/// write permission, a full disk — the effect keeps drawing, only the log is lost.
#[tauri::command]
pub fn glow_trace(line: String) -> bool {
    append_trace_line(TRACE_PATH, &line, SystemTime::now())
}

/// The force file's current instruction, or `null` when there is none.
///
/// `0`–`3` come back as numbers and `burst` as a string, which is exactly the shape the frontend
/// switches on: `if (v === 'burst') … else if (typeof v === 'number') …`.
#[tauri::command]
pub fn glow_debug_poll() -> Option<serde_json::Value> {
    match std::fs::read_to_string(FORCE_PATH) {
        Ok(text) => parse_force(&text),
        Err(_) => None,
    }
}

/// What a force file's contents mean. Whole-string, trimmed, and case-folded on the one word, so
/// `echo 3 >` (with its trailing newline) works and `echo BURST >` does too.
pub fn parse_force(text: &str) -> Option<serde_json::Value> {
    let trimmed = text.trim();
    if trimmed.eq_ignore_ascii_case("burst") {
        return Some(serde_json::Value::String("burst".into()));
    }
    match trimmed.parse::<u8>() {
        Ok(level) if level <= 3 => Some(serde_json::Value::from(level)),
        // 4 and up, `-1`, `nonsense`, `""` — all "no instruction", not an error.
        _ => None,
    }
}

/// Writes `at line` to `path`, rotating first when the file has grown past the cap.
pub fn append_trace_line(path: &str, line: &str, at: SystemTime) -> bool {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > TRACE_MAX_BYTES {
            let _ = std::fs::remove_file(path);
        }
    }
    // The line itself may carry newlines (a multi-line note); the stamp belongs to the first one.
    let body = line.replace('\n', " ⏎ ");
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut file) => writeln!(file, "{} {}", iso8601_utc(at), body).is_ok(),
        Err(_) => false,
    }
}

/// `2026-02-14T09:31:07.412Z` — ISO 8601, UTC, millisecond precision.
pub fn iso8601_utc(at: SystemTime) -> String {
    let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs() as i64;
    let millis = since.subsec_millis();
    let (y, mo, d, h, mi, s) = civil_from_unix(secs);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{millis:03}Z")
}

/// Days-since-epoch to a civil date, by Howard Hinnant's `civil_from_days` (proleptic Gregorian,
/// valid for any date this decade and every one after it). No dependency, no timezone data.
fn civil_from_unix(unix_secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11], March-based
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    let h = (secs_of_day / 3600) as u32;
    let mi = ((secs_of_day % 3600) / 60) as u32;
    let s = (secs_of_day % 60) as u32;
    (year, m, d, h, mi, s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp(unix_ms: u64) -> String {
        iso8601_utc(UNIX_EPOCH + std::time::Duration::from_millis(unix_ms))
    }

    #[test]
    fn the_epoch_is_a_valid_iso8601_instant() {
        assert_eq!(stamp(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(stamp(1_000), "1970-01-01T00:00:01.000Z");
        assert_eq!(stamp(86_400_000), "1970-01-02T00:00:00.000Z");
        // A leap day, a leap year's February, and the rollover into a non-leap March.
        assert_eq!(stamp(1_709_164_800_000), "2024-02-29T00:00:00.000Z");
        assert_eq!(stamp(1_740_787_200_000), "2025-03-01T00:00:00.000Z");
        // 2026-02-14T09:31:07.412Z, the shape the report quotes.
        assert_eq!(stamp(1_771_061_467_412), "2026-02-14T09:31:07.412Z");
    }

    #[test]
    fn the_stamp_is_always_the_same_width() {
        // Fixed width and zero padded, so `sort` on the file is chronological.
        for ms in [
            1_771_061_467_412u64,
            951_782_400_000,
            1_000_000_000_000,
            4_102_444_800_000,
        ] {
            let s = stamp(ms);
            assert_eq!(s.len(), 24, "unpadded timestamp: {s}");
            assert!(s.ends_with('Z') && s.as_bytes()[10] == b'T', "{s}");
        }
    }

    #[test]
    fn a_force_file_says_one_of_four_levels_or_burst_or_nothing() {
        assert_eq!(parse_force("0\n"), Some(serde_json::json!(0)));
        assert_eq!(parse_force("3"), Some(serde_json::json!(3)));
        assert_eq!(parse_force(" 2 \n"), Some(serde_json::json!(2)));
        assert_eq!(
            parse_force("burst\n"),
            Some(serde_json::Value::String("burst".into()))
        );
        assert_eq!(
            parse_force("BURST"),
            Some(serde_json::Value::String("burst".into()))
        );
        // Everything else is "no instruction": a 4th level does not exist, and a typo must not
        // wedge the glow at a level nobody can explain.
        for nothing in ["", "\n", "4", "99", "-1", "two", "bursty", "3 3"] {
            assert_eq!(parse_force(nothing), None, "{nothing:?} should not force anything");
        }
    }

    #[test]
    fn every_trace_line_is_stamped_and_a_bad_path_is_just_false() {
        let path = std::env::temp_dir().join(format!(
            "kurocat-glow-test-{}-{}.log",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let path_str = path.to_string_lossy().to_string();
        let at = UNIX_EPOCH + std::time::Duration::from_millis(1_771_061_467_412);
        assert!(append_trace_line(&path_str, "event=升到L2 level=2 energy=0.412 cps=8.0", at));
        assert!(append_trace_line(&path_str, "event=極限突破", at));
        let text = std::fs::read_to_string(&path).expect("log was written");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("2026-02-14T09:31:07.412Z event=升到L2"), "{text}");
        assert!(lines[1].ends_with(" event=極限突破"), "{text}");
        let _ = std::fs::remove_file(&path);

        // A directory that does not exist, and a path that is a directory: no panic, `false`.
        assert!(!append_trace_line("/nonexistent-kurocat-dir/x.log", "x", at));
        assert!(!append_trace_line("/tmp", "x", at));
    }

    #[test]
    fn a_newline_in_the_line_cannot_break_the_one_line_per_transition_shape() {
        let path = std::env::temp_dir().join(format!(
            "kurocat-glow-test-multiline-{}.log",
            std::process::id()
        ));
        let path_str = path.to_string_lossy().to_string();
        let at = UNIX_EPOCH + std::time::Duration::from_millis(1_771_061_467_412);
        assert!(append_trace_line(&path_str, "a\nb\nc", at));
        let text = std::fs::read_to_string(&path).expect("log was written");
        assert_eq!(text.lines().count(), 1, "{text}");
        assert!(text.contains("a ⏎ b ⏎ c"), "{text}");
        let _ = std::fs::remove_file(&path);
    }
}
