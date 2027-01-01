//! LOCAL FORK — bubble stack normalized click-through hit rect.

use std::sync::{Mutex, OnceLock};

const HIT_SLOP: f64 = 0.004;
static HIT_RECT: OnceLock<Mutex<Option<[f64; 4]>>> = OnceLock::new();

fn rect_slot() -> &'static Mutex<Option<[f64; 4]>> {
    HIT_RECT.get_or_init(|| Mutex::new(None))
}

pub(crate) fn sanitize_rect(raw: Option<&[f64]>) -> Option<[f64; 4]> {
    let &[l, t, w, h] = raw? else { return None; };
    if ![l, t, w, h].iter().all(|v| v.is_finite()) { return None; }
    let out = [l, t, w, h].map(|v| v.clamp(-1.0, 2.0));
    (out[2] > 0.0 && out[3] > 0.0).then_some(out)
}

pub(crate) fn rect_contains(rect: [f64; 4], rx: f64, ry: f64) -> bool {
    let [left, top, width, height] = rect;
    let (x, y) = (rx - left, ry - top);
    x >= -HIT_SLOP && y >= -HIT_SLOP && x <= width + HIT_SLOP && y <= height + HIT_SLOP
}

#[allow(dead_code)]
pub(crate) fn cursor_over(rx: f64, ry: f64) -> bool {
    rx.is_finite()
        && ry.is_finite()
        && rect_slot().lock().ok().and_then(|s| *s).is_some_and(|r| rect_contains(r, rx, ry))
}

#[tauri::command]
pub fn set_bubble_hit_rect(rect: Option<Vec<f64>>) {
    let next = sanitize_rect(rect.as_deref());
    if let Ok(mut slot) = rect_slot().lock() { *slot = next; }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_rect_sanitize_contains_and_clear() {
        let rect = sanitize_rect(Some(&[-0.15, 0.02, 0.6, 0.2])).unwrap();
        for (x, y, want) in [(0.1, 0.1, true), (-0.14, 0.03, true), (0.5, 0.5, false), (0.9, 0.1, false), (0.1, -0.3, false)] {
            assert_eq!(rect_contains(rect, x, y), want);
        }
        for bad in [None, Some(&[][..]), Some(&[0.0, 0.0, 0.0]), Some(&[0.0, 0.0, 0.0, 0.2]), Some(&[0.0, 0.0, 0.4, f64::NAN])] {
            assert_eq!(sanitize_rect(bad), None);
        }
        if let Ok(mut slot) = rect_slot().lock() { *slot = sanitize_rect(Some(&[0.0, 0.0, 0.5, 0.5])); }
        assert!(cursor_over(0.25, 0.25));
        set_bubble_hit_rect(None);
        assert!(!cursor_over(0.25, 0.25) && !cursor_over(f64::NAN, 0.25));
    }
}
