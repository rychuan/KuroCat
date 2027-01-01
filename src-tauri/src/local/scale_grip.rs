//! LOCAL FORK — persistent front-bezel scale grip native half (macOS P0).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewWindow};
use crate::local::bubble_hit::{rect_contains, sanitize_rect};
use crate::AppState;

static GRIP_HIT_RECT: OnceLock<Mutex<Option<[f64; 4]>>> = OnceLock::new();
static PREVIEW_ACTIVE: AtomicBool = AtomicBool::new(false);

fn grip_rect_slot() -> &'static Mutex<Option<[f64; 4]>> {
    GRIP_HIT_RECT.get_or_init(|| Mutex::new(None))
}

#[allow(dead_code)]
pub(crate) fn cursor_over(rx: f64, ry: f64) -> bool {
    rx.is_finite()
        && ry.is_finite()
        && grip_rect_slot().lock().ok().and_then(|s| *s).is_some_and(|r| rect_contains(r, rx, ry))
}

#[tauri::command]
pub fn set_scale_grip_hit_rect(rect: Option<Vec<f64>>) {
    let next = sanitize_rect(rect.as_deref());
    if let Ok(mut slot) = grip_rect_slot().lock() { *slot = next; }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn top_left_resize_frame(
    old_frame: (f64, f64, f64, f64),
    new_w: f64,
    new_h: f64,
    screens: &[((f64, f64, f64, f64), (f64, f64, f64, f64))],
) -> (f64, f64, f64, f64) {
    let (ox, oy, ow, oh) = old_frame;
    let (nw, nh) = (new_w.max(1.0), new_h.max(1.0));
    let (cx, cy) = (ox, oy + oh - nh);
    if let Some((vx, vy, vw, vh)) = crate::macos_active_visible_frame(screens, ox + ow * 0.5, oy + oh * 0.5) {
        let (max_x, max_y) = ((vx + vw - nw).max(vx), (vy + vh - nh).max(vy));
        if cx < vx || cx > max_x || cy < vy || cy > max_y {
            return (cx.clamp(vx, max_x), cy.clamp(vy, max_y), nw, nh);
        }
    }
    crate::macos_clamp_frame_to_screens((cx, cy, nw, nh), screens)
}

#[cfg(target_os = "macos")]
fn apply_top_left_resize_on_main(window: &WebviewWindow, mtm: objc2::MainThreadMarker, new_w: f64, new_h: f64) -> Option<(i32, i32, f64, f64)> {
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let native = unsafe { window.ns_window().ok()?.cast::<NSWindow>().as_ref()? };
    let old = native.frame();
    let screens: Vec<_> = NSScreen::screens(mtm).iter().map(|s| {
        let (f, v) = (s.frame(), s.visibleFrame());
        ((f.origin.x, f.origin.y, f.size.width, f.size.height), (v.origin.x, v.origin.y, v.size.width, v.size.height))
    }).collect();
    let (nx, ny, nw, nh) = top_left_resize_frame((old.origin.x, old.origin.y, old.size.width, old.size.height), new_w, new_h, &screens);
    native.setFrame_display(NSRect::new(NSPoint::new(nx, ny), NSSize::new(nw, nh)), true);
    crate::invalidate_macos_window_geom_cache();
    let actual = native.frame();
    let (px, py) = window.outer_position().ok().map(|p| (p.x, p.y)).unwrap_or((actual.origin.x.round() as i32, actual.origin.y.round() as i32));
    Some((px, py, actual.origin.x, actual.origin.y))
}

#[cfg(target_os = "macos")]
fn apply_top_left_resize(window: &WebviewWindow, new_w: f64, new_h: f64) -> Option<(i32, i32, f64, f64)> {
    if let Some(mtm) = objc2::MainThreadMarker::new() {
        return objc2::rc::autoreleasepool(|_| apply_top_left_resize_on_main(window, mtm, new_w, new_h));
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let win = window.clone();
    window.app_handle().run_on_main_thread(move || {
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let _ = tx.send(objc2::rc::autoreleasepool(|_| apply_top_left_resize_on_main(&win, mtm, new_w, new_h)));
        }
    }).ok()?;
    rx.recv_timeout(std::time::Duration::from_millis(500)).ok().flatten()
}

#[cfg(not(target_os = "macos"))]
fn apply_top_left_resize(_window: &WebviewWindow, _new_w: f64, _new_h: f64) -> Option<(i32, i32)> { None }

#[allow(dead_code)]
fn current_layout(app: &AppHandle) -> String {
    app.state::<AppState>().settings.lock().map(|s| s.keyboard_layout.clone()).unwrap_or_else(|_| "65".into())
}

fn peek_edge(app: &AppHandle) -> String {
    app.state::<AppState>().peek_edge.lock().map(|g| g.clone()).unwrap_or_else(|_| "none".into())
}

pub(crate) fn preview_top_left_resize(app: &AppHandle, scale: f64, finalize: bool) {
    #[cfg(target_os = "macos")]
    {
        let Some(window) = app.get_webview_window("main") else { PREVIEW_ACTIVE.store(false, Ordering::Relaxed); return; };
        if peek_edge(app) != "none" {
            if finalize { end_preview_session(app); }
            return;
        }
        if PREVIEW_ACTIVE.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            crate::handover_stage::cancel(app);
            crate::bubble_headroom::collapse_for_resize(app);
        }
        let (new_w, new_h) = crate::window_dimensions(&current_layout(app), scale.clamp(0.20, 2.00));
        let _ = apply_top_left_resize(&window, new_w, new_h);
        if finalize { end_preview_session(app); }
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, scale, finalize); }
}

pub(crate) fn end_preview_session(app: &AppHandle) {
    if PREVIEW_ACTIVE.swap(false, Ordering::AcqRel) {
        crate::bubble_headroom::notify_resize_settled(app);
    }
}

pub(crate) fn resize_window_anchored_top_left(window: &WebviewWindow, layout: &str, scale: f64) -> Option<(i32, i32)> {
    if peek_edge(window.app_handle()) != "none" {
        return crate::resize_window_anchored_bottom_right(window, layout, scale);
    }
    #[cfg(target_os = "macos")]
    {
        crate::handover_stage::cancel(window.app_handle());
        crate::bubble_headroom::collapse_for_resize(window.app_handle());
        let (new_w, new_h) = crate::window_dimensions(layout, scale.clamp(0.20, 2.00));
        let res = apply_top_left_resize(window, new_w, new_h).map(|(px, py, lx, ly)| {
            if let Ok(mut s) = window.state::<AppState>().settings.lock() {
                s.mac_origin_x = Some(lx);
                s.mac_origin_y = Some(ly);
            }
            (px, py)
        });
        crate::bubble_headroom::notify_resize_settled(window.app_handle());
        res
    }
    #[cfg(not(target_os = "macos"))]
    crate::resize_window_anchored_bottom_right(window, layout, scale)
}

#[cfg(test)]
mod tests {
    use super::*;
    static HIT_TEST_LOCK: Mutex<()> = Mutex::new(());
    const SCREENS: [((f64, f64, f64, f64), (f64, f64, f64, f64)); 1] = [((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1055.0))];

    #[test]
    fn grip_hit_box_and_clear() {
        let _g = HIT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        set_scale_grip_hit_rect(Some(vec![0.60, 0.80, 0.05, 0.05]));
        for (x, y, want) in [(0.62, 0.82, true), (0.60, 0.80, true), (0.10, 0.10, false), (0.90, 0.82, false), (f64::NAN, 0.82, false)] {
            assert_eq!(cursor_over(x, y), want);
        }
        set_scale_grip_hit_rect(Some(vec![0.10, 0.80, 0.80, 0.10]));
        for (x, y, want) in [(0.11, 0.85, true), (0.50, 0.85, true), (0.89, 0.85, true), (0.95, 0.85, false)] {
            assert_eq!(cursor_over(x, y), want);
        }
        set_scale_grip_hit_rect(None);
        assert!(!cursor_over(0.50, 0.85));
        set_scale_grip_hit_rect(Some(vec![0.60, 0.80, 0.0, 0.05]));
        assert!(!cursor_over(0.60, 0.80));
    }

    #[test]
    fn top_left_frame_math_and_dimensions() {
        let old = (100.0, 200.0, 420.0, 440.0);
        for (nw, nh) in [(470.0, 480.0), (210.0, 220.0)] {
            let (x, y, w, h) = top_left_resize_frame(old, nw, nh, &SCREENS);
            assert!((x - 100.0).abs() < 1e-9 && (y - (200.0 + 440.0 - nh)).abs() < 1e-9 && (y + h - 640.0).abs() < 1e-9);
            assert!((w - nw).abs() < 1e-9 && (h - nh).abs() < 1e-9);
        }
        let (x, y, w, h) = top_left_resize_frame((1500.0, 500.0, 420.0, 440.0), 600.0, 600.0, &SCREENS);
        assert!((w, h) == (600.0, 600.0) && x + w <= 1920.0 + 1e-9 && y >= 0.0 && y + h <= 1055.0 + 1e-9);
        let p = top_left_resize_frame((240.0, 300.0, 420.0, 440.0), 630.0, 660.0, &SCREENS);
        assert_eq!(p, top_left_resize_frame((240.0, 300.0, 420.0, 440.0), 630.0, 660.0, &SCREENS));
        for (layout, scale, want) in [
            ("65", 0.20, (100.0, 100.0)), ("65", 0.50, (210.0, 220.0)), ("65", 1.00, (420.0, 440.0)),
            ("65", 1.50, (630.0, 660.0)), ("65", 2.00, (840.0, 880.0)), ("98", 1.00, (480.0, 450.0)),
            ("108", 1.00, (540.0, 456.0)), ("macbook", 1.00, (420.0, 440.0)),
        ] { assert_eq!(crate::window_dimensions(layout, scale), want); }
    }
}
