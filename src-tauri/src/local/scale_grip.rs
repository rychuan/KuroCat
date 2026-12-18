//! LOCAL FORK — the hover scale grip's TOP-LEFT-anchored window resize.
//!
//! Owner (2026-12-18, plan B): dragging the grip on the keyboard's bottom-right corner rescales the
//! pet while the window's TOP-LEFT corner stays pinned and the bottom-right corner follows the
//! pointer. The classic `update_settings` resize anchors bottom-right and would slide the cat
//! around; this command is the only place the grip commits a scale.
//!
//! macOS is the primary target and reuses the same atomic AppKit `setFrame:display:YES` path as
//! `macos_window::resize_anchored`, only with the top edge anchored. Windows/Linux do a
//! best-effort logical resize then restore the old physical top-left with a monitor clamp (the
//! spec allows them to differ slightly). Peek is never active while the grip is visible, but a
//! peek edge still falls back to the existing bottom-right path so a stray call cannot unsnap it.
//!
//! Upstream `lib.rs` only gains the `invoke_handler` entry (`local::scale_grip::resize_window_scale_top_left`).

use std::sync::{Mutex, OnceLock};

use tauri::{Manager, WebviewWindow};

use crate::config::save_settings;
use crate::local::bubble_hit::{rect_contains, sanitize_rect};
use crate::AppState;

/// The grip's own hit box, in pet-stage fractions — same frame as the agent pill stack.
static GRIP_HIT_RECT: OnceLock<Mutex<Option<[f64; 4]>>> = OnceLock::new();

fn grip_rect_slot() -> &'static Mutex<Option<[f64; 4]>> {
    GRIP_HIT_RECT.get_or_init(|| Mutex::new(None))
}

/// Is the cursor (pet-stage-normalized) over the scale grip?
///
/// The pet window is click-through just outside the cat/keyboard silhouette, and the grip sits
/// 8 px past the keyboard corner. Without this claim the very first `pointerdown` would land on
/// the desktop. A `null` report (grip unavailable / engine gone) releases the box again.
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

/// The frontend's only message to this module: "the grip is here" (or `null`: "it is gone").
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
            return (
                cand_x.clamp(vx, max_x),
                cand_y.clamp(vy, max_y),
                nw,
                nh,
            );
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

#[cfg(not(target_os = "macos"))]
fn apply_top_left_resize(window: &WebviewWindow, new_w: f64, new_h: f64) -> Option<(i32, i32)> {
    let old = window.outer_position().ok()?;
    window
        .set_size(tauri::LogicalSize::new(new_w, new_h))
        .ok()?;
    let mut x = old.x;
    let mut y = old.y;
    if let Ok(Some(monitor)) = window.current_monitor() {
        let factor = monitor.scale_factor();
        let origin = monitor.position();
        let size = monitor.size();
        let win_w = (new_w * factor).round() as i32;
        let win_h = (new_h * factor).round() as i32;
        x = x.clamp(origin.x, (origin.x + size.width as i32 - win_w).max(origin.x));
        y = y.clamp(origin.y, (origin.y + size.height as i32 - win_h).max(origin.y));
    }
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .ok()?;
    Some((x, y))
}

/// Commit one scale from the hover grip. Previews never reach Rust; only the settled value does.
#[tauri::command]
pub async fn resize_window_scale_top_left(window: WebviewWindow, scale: f64) -> Result<(), String> {
    let scale = scale.clamp(0.20, 2.00);
    let app = window.app_handle().clone();
    let (layout, peek_edge) = {
        let state = app.state::<AppState>();
        let layout = state
            .settings
            .lock()
            .map(|s| s.keyboard_layout.clone())
            .unwrap_or_else(|_| "65".to_string());
        let peek = state
            .peek_edge
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "none".to_string());
        (layout, peek)
    };
    let (new_w, new_h) = crate::window_dimensions(&layout, scale);

    crate::handover_stage::cancel(&app);
    crate::bubble_headroom::collapse_for_resize(&app);

    // The grip hides while peeking, but stay safe: reuse the classic anchor so a stray call can
    // never unsnap the Edge-Peek flush edge.
    if peek_edge != "none" {
        let win = window.clone();
        let layout = layout.clone();
        let resized = tauri::async_runtime::spawn_blocking(move || {
            crate::resize_window_anchored_bottom_right(&win, &layout, scale)
        })
        .await
        .map_err(|e| e.to_string())?;
        crate::bubble_headroom::notify_resize_settled(&app);
        if let Some((px, py)) = resized {
            let state = app.state::<AppState>();
            let locked = state.settings.lock();
            if let Ok(mut s) = locked {
                s.scale = scale;
                s.x = Some(px);
                s.y = Some(py);
                save_settings(&s);
                drop(s);
            }
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    let applied = {
        let win = window.clone();
        tauri::async_runtime::spawn_blocking(move || apply_top_left_resize(&win, new_w, new_h))
            .await
            .map_err(|e| e.to_string())?
    };
    #[cfg(not(target_os = "macos"))]
    let applied = {
        let win = window.clone();
        tauri::async_runtime::spawn_blocking(move || apply_top_left_resize(&win, new_w, new_h))
            .await
            .map_err(|e| e.to_string())?
    };

    crate::bubble_headroom::notify_resize_settled(&app);

    let state = app.state::<AppState>();
    let mut s = state.settings.lock().map_err(|_| "settings lock".to_string())?;
    s.scale = scale;
    #[cfg(target_os = "macos")]
    {
        if let Some((px, py, lx, ly)) = applied {
            s.x = Some(px);
            s.y = Some(py);
            s.mac_origin_x = Some(lx);
            s.mac_origin_y = Some(ly);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some((px, py)) = applied {
            s.x = Some(px);
            s.y = Some(py);
        }
    }
    save_settings(&s);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hit-rect slot is process-global; keep the two tests that touch it from interleaving.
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
}
