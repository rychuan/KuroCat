//! LOCAL FORK — the bubble stack's claim on the mouse, kept out of `lib.rs`.
//!
//! The pet window is click-through everywhere except the cat's own silhouette
//! (`is_over_interactive_silhouette`). The agent pills live *above* the stage, in the transparent
//! headroom the window grows for them, so a pill was invisible to the mouse: no hover tooltip,
//! no click. Rather than teach the silhouette maths about pills (and risk swallowing desktop
//! clicks), the frontend reports the stack's own box, in pet-stage-normalized coordinates, and
//! this module answers exactly one question: is the cursor inside that box right now?
//!
//! The box is the *pill stack*, not the window: the cat keeps its own rects, and every pixel
//! outside the stack stays click-through. Nothing here is macOS-specific — on Linux the input
//! region is a static silhouette, so a pill there is still inert (documented in LOCAL_FORK.md).
//!
//! See LOCAL_FORK.md for the merge rules.

use std::sync::{Mutex, OnceLock};

/// A little slack around the reported box so the 2px edge of a pill is not a pixel hunt.
const HIT_SLOP: f64 = 0.004;

/// Where the pill stack is, as `[left, top, width, height]` fractions of the pet stage.
static HIT_RECT: OnceLock<Mutex<Option<[f64; 4]>>> = OnceLock::new();

fn rect_slot() -> &'static Mutex<Option<[f64; 4]>> {
    HIT_RECT.get_or_init(|| Mutex::new(None))
}

/// Accepts the reported box only when it is usable: four finite numbers with a real area.
///
/// A hidden stack reports `null` (or an all-zero box), which clears the claim instead of leaving
/// a stale rectangle eating desktop clicks where the pills used to be.
pub(crate) fn sanitize_rect(raw: Option<&[f64]>) -> Option<[f64; 4]> {
    let values = raw?;
    if values.len() != 4 {
        return None;
    }
    let mut out = [0.0_f64; 4];
    for (slot, value) in out.iter_mut().zip(values.iter()) {
        if !value.is_finite() {
            return None;
        }
        // The stack can sit slightly above the stage (negative `top`) while the window is still
        // growing its headroom, so the box is clamped into the same 0..1 frame the hit test uses.
        *slot = value.clamp(-1.0, 2.0);
    }
    if out[2] <= 0.0 || out[3] <= 0.0 {
        return None;
    }
    out[2] = out[2].min(4.0);
    out[3] = out[3].min(4.0);
    Some(out)
}

pub(crate) fn rect_contains(rect: [f64; 4], rx: f64, ry: f64) -> bool {
    let [left, top, width, height] = rect;
    let x = rx - left;
    let y = ry - top;
    x >= -HIT_SLOP && y >= -HIT_SLOP && x <= width + HIT_SLOP && y <= height + HIT_SLOP
}

/// Is the cursor (in pet-stage-normalized coordinates) over the pill stack?
///
/// `false` when the stack has never been reported, which is the ordinary state of a pet with no
/// agents running: the window stays fully click-through.
#[allow(dead_code)] // Linux keeps a static input region, so only the shared branch calls this.
pub(crate) fn cursor_over(rx: f64, ry: f64) -> bool {
    if !rx.is_finite() || !ry.is_finite() {
        return false;
    }
    let Ok(slot) = rect_slot().lock() else {
        return false;
    };
    match *slot {
        Some(rect) => rect_contains(rect, rx, ry),
        None => false,
    }
}

/// The frontend's only message to this module: "the pills are here" (or `null`: "they are gone").
#[tauri::command]
pub fn set_bubble_hit_rect(rect: Option<Vec<f64>>) {
    let next = sanitize_rect(rect.as_deref());
    if let Ok(mut slot) = rect_slot().lock() {
        *slot = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reported_box_claims_only_itself() {
        let rect = sanitize_rect(Some(&[-0.15, 0.02, 0.6, 0.2])).expect("usable box");
        assert!(rect_contains(rect, 0.1, 0.1), "inside the stack");
        assert!(rect_contains(rect, -0.14, 0.03), "the top-left corner is inside");
        assert!(!rect_contains(rect, 0.5, 0.5), "the cat below the stack stays clickable");
        assert!(!rect_contains(rect, 0.9, 0.1), "beside the stack is the desktop's");
        assert!(!rect_contains(rect, 0.1, -0.3), "above the stack is the desktop's");
    }

    #[test]
    fn an_unusable_box_claims_nothing() {
        assert_eq!(sanitize_rect(None), None, "no report, no claim");
        assert_eq!(sanitize_rect(Some(&[])), None);
        assert_eq!(sanitize_rect(Some(&[0.0, 0.0, 0.0])), None, "three numbers is not a box");
        assert_eq!(sanitize_rect(Some(&[0.0, 0.0, 0.0, 0.2])), None, "a zero-width pill is gone");
        assert_eq!(sanitize_rect(Some(&[0.0, 0.0, 0.4, f64::NAN])), None);
    }

    #[test]
    fn a_cleared_rect_stops_capturing_the_mouse() {
        if let Ok(mut slot) = rect_slot().lock() {
            *slot = sanitize_rect(Some(&[0.0, 0.0, 0.5, 0.5]));
        }
        assert!(cursor_over(0.25, 0.25));
        set_bubble_hit_rect(None);
        assert!(!cursor_over(0.25, 0.25), "a hidden stack releases the mouse");
        assert!(!cursor_over(f64::NAN, 0.25));
    }
}
