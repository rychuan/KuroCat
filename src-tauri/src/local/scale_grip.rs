//! LOCAL FORK — the persistent scale grip's native half (macOS P0).
//!
//! Owner (2026-12-18, plan-29 v2): dragging the grip on the keyboard's bottom-right corner resizes
//! the REAL window with its top-left pinned. Previews and the final commit share this module's
//! top-left AppKit frame math; only the commit goes through `update_settings`, so normalize, save,
//! `kuro-settings`, tray/menu reposition and the aquarium all run exactly once on release.
//!
//! What lives here:
//!   - `set_scale_grip_hit_rect` / `cursor_over`: the front-bezel click-through claim (macOS UI).
//!   - `preview_top_left_resize`: rAF-driven native resize for the drag, no settings writes.
//!   - `resize_window_anchored_top_left`: the commit's resize, dispatched from `update_settings`.
//!   - `top_left_resize_frame`: the shared, unit-tested frame math.
//!
//! Windows/Linux keep the grip hidden until an equivalent native path is implemented, so the
//! preview no-ops and a top-left commit falls back to the classic bottom-right anchor.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::local::bubble_hit::{rect_contains, sanitize_rect};
use crate::AppState;

/// The grip's own hit box, in pet-stage fractions — same frame as the agent pill stack.
static GRIP_HIT_RECT: OnceLock<Mutex<Option<[f64; 4]>>> = OnceLock::new();

/// True between the first top-left preview of a drag and its cancel/commit, so handover and the
/// bubble apron are collapsed once per drag instead of once per frame.
static PREVIEW_ACTIVE: AtomicBool = AtomicBool::new(false);

fn grip_rect_slot() -> &'static Mutex<Option<[f64; 4]>> {
    GRIP_HIT_RECT.get_or_init(|| Mutex::new(None))
}

/// Is the cursor (pet-stage-normalized) over the scale grip?
///
/// The pet window can be click-through over the keyboard's front bezel. The persistent claim lets
/// that whole band receive the first `pointerdown`; `null` (exclusive mode / engine gone) releases it.
#[allow(dead_code)] // Linux keeps a static input region, so only the shared branch calls this.
pub(crate) fn cursor_over(rx: f64, ry: f64) -> bool {
    if !rx.is_finite() || !ry.is_finite() {
        return false;
    }
    let Ok(slot) = grip_rect_slot().lock() else {
        return false;
    };
    match *slot {
        Some(rect) => rect_contains(rect, rx, ry),
        None => false,
    }
}

/// The frontend's only hit-rect message: "the grip is visible here" (or `null`: hidden/gone).
#[tauri::command]
pub fn set_scale_grip_hit_rect(rect: Option<Vec<f64>>) {
    let next = sanitize_rect(rect.as_deref());
    if let Ok(mut slot) = grip_rect_slot().lock() {
        *slot = next;
    }
}

/// AppKit Y-up frame math for a top-left-anchored resize. `origin.y` is the BOTTOM edge, so keeping
/// the top edge fixed moves the origin by `old_height - new_height`; the result is clamped onto the
/// connected screens so scaling up can never push the pet off-screen.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn top_left_resize_frame(
    old_frame: (f64, f64, f64, f64),
    new_w: f64,
    new_h: f64,
    screens: &[((f64, f64, f64, f64), (f64, f64, f64, f64))],
) -> (f64, f64, f64, f64) {
    let (ox, oy, ow, oh) = old_frame;
    let nw = new_w.max(1.0);
    let nh = new_h.max(1.0);
    let (cand_x, cand_y) = (ox, oy + oh - nh);
    // Prefer the display the window was on, and clamp fully inside its visibleFrame when growth
    // would cross an edge (same rule as `macos_anchored_resize_frame`'s peek-none branch).
    if let Some((vx, vy, vw, vh)) =
        crate::macos_active_visible_frame(screens, ox + ow * 0.5, oy + oh * 0.5)
    {
        let max_x = (vx + vw - nw).max(vx);
        let max_y = (vy + vh - nh).max(vy);
        if cand_x < vx || cand_x > max_x || cand_y < vy || cand_y > max_y {
            return (cand_x.clamp(vx, max_x), cand_y.clamp(vy, max_y), nw, nh);
        }
    }
    crate::macos_clamp_frame_to_screens((cand_x, cand_y, nw, nh), screens)
}

#[cfg(target_os = "macos")]
fn apply_top_left_resize_on_main(
    window: &WebviewWindow,
    mtm: objc2::MainThreadMarker,
    new_w: f64,
    new_h: f64,
) -> Option<(i32, i32, f64, f64)> {
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let native = window.ns_window().ok()?.cast::<NSWindow>();
    // Tauri owns the NSWindow; the reference stays on the main thread for this call.
    let native = unsafe { native.as_ref()? };
    let old = native.frame();

    let mut screens: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = Vec::new();
    for screen in NSScreen::screens(mtm).iter() {
        let f = screen.frame();
        let v = screen.visibleFrame();
        screens.push((
            (f.origin.x, f.origin.y, f.size.width, f.size.height),
            (v.origin.x, v.origin.y, v.size.width, v.size.height),
        ));
    }

    let (nx, ny, nw, nh) = top_left_resize_frame(
        (old.origin.x, old.origin.y, old.size.width, old.size.height),
        new_w,
        new_h,
        &screens,
    );
    native.setFrame_display(NSRect::new(NSPoint::new(nx, ny), NSSize::new(nw, nh)), true);
    crate::invalidate_macos_window_geom_cache();
    let actual = native.frame();
    let (px, py) = window
        .outer_position()
        .ok()
        .map(|p| (p.x, p.y))
        .unwrap_or((actual.origin.x.round() as i32, actual.origin.y.round() as i32));
    Some((px, py, actual.origin.x, actual.origin.y))
}

#[cfg(target_os = "macos")]
fn apply_top_left_resize(
    window: &WebviewWindow,
    new_w: f64,
    new_h: f64,
) -> Option<(i32, i32, f64, f64)> {
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        return objc2::rc::autoreleasepool(|_| {
            apply_top_left_resize_on_main(window, mtm, new_w, new_h)
        });
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let win = window.clone();
    if window
        .app_handle()
        .run_on_main_thread(move || {
            if let Some(mtm) = objc2::MainThreadMarker::new() {
                let out = objc2::rc::autoreleasepool(|_| {
                    apply_top_left_resize_on_main(&win, mtm, new_w, new_h)
                });
                let _ = tx.send(out);
            }
        })
        .is_err()
    {
        return None;
    }
    rx.recv_timeout(std::time::Duration::from_millis(500)).ok().flatten()
}

/// macOS only: Windows/Linux keep the grip hidden until their equivalent native path exists.
#[cfg(not(target_os = "macos"))]
fn apply_top_left_resize(_window: &WebviewWindow, _new_w: f64, _new_h: f64) -> Option<(i32, i32)> {
    None
}

#[allow(dead_code)] // macOS-only preview path; other platforms hide the grip
fn current_layout(app: &AppHandle) -> String {
    let state = app.state::<AppState>();
    state
        .settings
        .lock()
        .map(|s| s.keyboard_layout.clone())
        .unwrap_or_else(|_| "65".to_string())
}

fn peek_edge(app: &AppHandle) -> String {
    let state = app.state::<AppState>();
    state
        .peek_edge
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "none".to_string())
}

/// One drag-preview frame: resize the real window to the requested scale with the top-left pinned.
/// No settings writes, no `kuro-settings`; `finalize` is the frontend's cancel/restore tail, which
/// releases the headroom apron and closes the preview session.
pub(crate) fn preview_top_left_resize(app: &AppHandle, scale: f64, finalize: bool) {
    #[cfg(target_os = "macos")]
    {
        let Some(window) = app.get_webview_window("main") else {
            PREVIEW_ACTIVE.store(false, Ordering::Relaxed);
            return;
        };
        if peek_edge(app) != "none" {
            if finalize {
                PREVIEW_ACTIVE.store(false, Ordering::Relaxed);
                crate::bubble_headroom::notify_resize_settled(app);
            }
            return;
        }
        if PREVIEW_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            crate::handover_stage::cancel(app);
            crate::bubble_headroom::collapse_for_resize(app);
        }
        let (new_w, new_h) = crate::window_dimensions(&current_layout(app), scale.clamp(0.20, 2.00));
        let _ = apply_top_left_resize(&window, new_w, new_h);
        if finalize {
            PREVIEW_ACTIVE.store(false, Ordering::Relaxed);
            crate::bubble_headroom::notify_resize_settled(app);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, scale, finalize);
    }
}

/// Called by `update_settings` on every commit: a commit replaces the preview session. If a
/// preview had collapsed the headroom apron, release it even when the scale did not change
/// (double-click at 100 %, or a click that never moved).
pub(crate) fn end_preview_session(app: &AppHandle) {
    if PREVIEW_ACTIVE.swap(false, Ordering::AcqRel) {
        crate::bubble_headroom::notify_resize_settled(app);
    }
}

/// The commit's resize, sharing `top_left_resize_frame` with the preview. Returns the physical
/// top-left for `update_settings`'s patch, and refreshes the macOS logical origin (the normal
/// settings save reads it from state). Peek edge keeps the classic anchor for safety.
pub(crate) fn resize_window_anchored_top_left(
    window: &WebviewWindow,
    layout: &str,
    scale: f64,
) -> Option<(i32, i32)> {
    if peek_edge(window.app_handle()) != "none" {
        return crate::resize_window_anchored_bottom_right(window, layout, scale);
    }
    #[cfg(target_os = "macos")]
    {
        crate::handover_stage::cancel(window.app_handle());
        crate::bubble_headroom::collapse_for_resize(window.app_handle());
        let (new_w, new_h) = crate::window_dimensions(layout, scale.clamp(0.20, 2.00));
        if let Some((px, py, lx, ly)) = apply_top_left_resize(window, new_w, new_h) {
            let state = window.state::<AppState>();
            if let Ok(mut s) = state.settings.lock() {
                s.mac_origin_x = Some(lx);
                s.mac_origin_y = Some(ly);
            }
            crate::bubble_headroom::notify_resize_settled(window.app_handle());
            return Some((px, py));
        }
        crate::bubble_headroom::notify_resize_settled(window.app_handle());
        None
    }
    #[cfg(not(target_os = "macos"))]
    {
        // The grip is hidden off macOS; a top-left request must never invent a divergent path.
        let _ = (layout, scale);
        crate::resize_window_anchored_bottom_right(window, layout, scale)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hit-rect slot is process-global; keep the tests that touch it from interleaving.
    static HIT_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn screens() -> Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> {
        vec![(
            (0.0, 0.0, 1920.0, 1080.0),
            (0.0, 0.0, 1920.0, 1055.0),
        )]
    }

    #[test]
    fn a_reported_grip_box_claims_only_itself() {
        let _guard = HIT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set_scale_grip_hit_rect(Some(vec![0.60, 0.80, 0.05, 0.05]));
        assert!(cursor_over(0.62, 0.82), "inside the grip");
        assert!(cursor_over(0.60, 0.80), "top-left corner is inside");
        assert!(!cursor_over(0.10, 0.10), "the cat is not the grip");
        assert!(!cursor_over(0.90, 0.82), "beside the grip stays click-through");
        assert!(!cursor_over(f64::NAN, 0.82));
        set_scale_grip_hit_rect(None);
    }

    #[test]
    fn the_whole_front_bezel_claims_left_middle_and_right() {
        let _guard = HIT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set_scale_grip_hit_rect(Some(vec![0.10, 0.80, 0.80, 0.10]));
        assert!(cursor_over(0.11, 0.85), "left edge");
        assert!(cursor_over(0.50, 0.85), "middle");
        assert!(cursor_over(0.89, 0.85), "right edge");
        assert!(!cursor_over(0.95, 0.85), "outside the band");
        set_scale_grip_hit_rect(None);
    }

    #[test]
    fn an_unusable_or_cleared_grip_box_claims_nothing() {
        let _guard = HIT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set_scale_grip_hit_rect(Some(vec![0.60, 0.80, 0.05, 0.05]));
        assert!(cursor_over(0.62, 0.82));
        set_scale_grip_hit_rect(None);
        assert!(!cursor_over(0.62, 0.82), "a hidden grip releases the mouse");
        set_scale_grip_hit_rect(Some(vec![0.60, 0.80, 0.0, 0.05]));
        assert!(!cursor_over(0.60, 0.80), "a zero-width box is not a claim");
    }

    #[test]
    fn growing_keeps_the_top_left_corner_and_the_top_edge() {
        let old = (100.0, 200.0, 420.0, 440.0);
        let (x, y, w, h) = top_left_resize_frame(old, 470.0, 480.0, &screens());
        assert!((x - 100.0).abs() < 1e-9, "left moved: {x}");
        assert!((y - (200.0 + 440.0 - 480.0)).abs() < 1e-9, "origin: {y}");
        assert!((w - 470.0).abs() < 1e-9 && (h - 480.0).abs() < 1e-9);
        // AppKit Y-up: the TOP edge is origin.y + height and must not move.
        assert!((y + h - 640.0).abs() < 1e-9);
    }

    #[test]
    fn shrinking_keeps_the_top_edge_too() {
        let old = (100.0, 200.0, 420.0, 440.0);
        let (x, y, w, h) = top_left_resize_frame(old, 210.0, 220.0, &screens());
        assert!((x - 100.0).abs() < 1e-9);
        assert!((y - (200.0 + 440.0 - 220.0)).abs() < 1e-9);
        assert!((y + h - 640.0).abs() < 1e-9);
        assert!((w - 210.0).abs() < 1e-9 && (h - 220.0).abs() < 1e-9);
    }

    #[test]
    fn scaling_up_past_the_right_edge_is_clamped_onto_the_screen() {
        let old = (1500.0, 500.0, 420.0, 440.0);
        let (x, y, w, h) = top_left_resize_frame(old, 600.0, 600.0, &screens());
        assert_eq!(w, 600.0);
        assert_eq!(h, 600.0);
        assert!(x + w <= 1920.0 + 1e-9, "right edge escaped: {}", x + w);
        assert!(y >= 0.0 && y + h <= 1055.0 + 1e-9, "vertical escape: {y}..{}", y + h);
    }

    #[test]
    fn preview_and_commit_share_one_frame_rule() {
        // Both paths call `top_left_resize_frame` with the same inputs: a preview of 1.5× and the
        // commit of 1.5× must land on the identical frame (idempotent commit, no jump on release).
        let old = (240.0, 300.0, 420.0, 440.0);
        let preview = top_left_resize_frame(old, 630.0, 660.0, &screens());
        let commit = top_left_resize_frame(old, 630.0, 660.0, &screens());
        assert_eq!(preview, commit);
        assert!((preview.0 - 240.0).abs() < 1e-9);
        assert!((preview.1 + preview.3 - (300.0 + 440.0)).abs() < 1e-9);
    }

    #[test]
    fn window_dimensions_boundaries_keep_the_requested_scale() {
        // 65@20% is 84×88, still clamped to the 100×100 minimum; the requested scale stays 0.20 —
        // no "effective percentage" replacement.
        assert_eq!(crate::window_dimensions("65", 0.20), (100.0, 100.0));
        assert_eq!(crate::window_dimensions("65", 0.50), (210.0, 220.0));
        assert_eq!(crate::window_dimensions("65", 1.00), (420.0, 440.0));
        assert_eq!(crate::window_dimensions("65", 1.50), (630.0, 660.0));
        assert_eq!(crate::window_dimensions("65", 2.00), (840.0, 880.0));
        assert_eq!(crate::window_dimensions("98", 1.00), (480.0, 450.0));
        assert_eq!(crate::window_dimensions("108", 1.00), (540.0, 456.0));
        assert_eq!(crate::window_dimensions("macbook", 1.00), (420.0, 440.0));
    }
}
