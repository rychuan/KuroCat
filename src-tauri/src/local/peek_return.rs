//! LOCAL FORK — Edge-Peek window snapping and the peek return origin.
//!
//! Rounds 105–106 added the shared left/right window snap and the in-memory origin that
//! `set_peek_edge("none")` restores (belly double-click / head double-click). Those were living in
//! upstream's `lib.rs`, which is the file an upstream merge rewrites most often. This module now
//! owns the whole implementation: the Tauri command, the snap, the restore and the tests.
//!
//! `lib.rs` keeps exactly three one-line call sites:
//!
//!   - `invoke_handler`: `local::peek_return::set_peek_edge`
//!   - `clear_peek_state`: `local::peek_return::clear_peek_return_origin(app)`
//!   - `finalize_peek_edge_for_app`: `local::peek_return::apply_detected_peek_edge(app, &detected)`
//!
//! Behaviour is unchanged from round 106: the first successful snap remembers the window origin,
//! later snaps do not overwrite it, `none` restores it once, and a drag-out (`detected == "none"`)
//! drops it without moving the window.
//!
//! See LOCAL_FORK.md for the merge rules.

use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager};

use crate::{bubble_headroom, handover_stage, AppState};

/// First successful snap's window origin. Single main window, so a process-wide static is enough
/// (same pattern as `local/bubble_hit.rs`); it is never written to settings.
static PEEK_RETURN_ORIGIN: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();

fn origin_slot() -> &'static Mutex<Option<(f64, f64)>> {
    PEEK_RETURN_ORIGIN.get_or_init(|| Mutex::new(None))
}

/// The first successful snap remembers where the window was; later snaps keep it.
fn remember_return_origin(slot: &Mutex<Option<(f64, f64)>>, x: f64, y: f64) {
    if let Ok(mut guard) = slot.lock() {
        if guard.is_none() {
            *guard = Some((x, y));
        }
    }
}

fn take_return_origin(slot: &Mutex<Option<(f64, f64)>>) -> Option<(f64, f64)> {
    slot.lock().ok().and_then(|mut guard| guard.take())
}

fn clear_return_origin(slot: &Mutex<Option<(f64, f64)>>) {
    if let Ok(mut guard) = slot.lock() {
        *guard = None;
    }
}

fn remember_peek_return_origin(_app: &AppHandle, x: f64, y: f64) {
    remember_return_origin(origin_slot(), x, y);
}

fn take_peek_return_origin(_app: &AppHandle) -> Option<(f64, f64)> {
    take_return_origin(origin_slot())
}

/// Memory only: app exit / reset must not move the window.
pub(crate) fn clear_peek_return_origin(_app: &AppHandle) {
    clear_return_origin(origin_slot());
}

/// Put the window back where the first peek snap found it. Consumes the memory slot.
fn restore_peek_return_origin(app: &AppHandle) -> bool {
    let Some((x, y)) = take_peek_return_origin(app) else {
        return false;
    };
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::set_window_origin(app, x, y);
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(win) = app.get_webview_window("main") else {
            return false;
        };
        let (px, py) = (x.round() as i32, y.round() as i32);
        #[cfg(windows)]
        {
            if crate::win_needs_win7_ulw() {
                crate::win7_layered::set_position(px, py);
                if crate::win7_layered::is_overlay_active() {
                    let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                }
                return true;
            }
            return win
                .set_position(tauri::PhysicalPosition::new(px, py))
                .is_ok();
        }
        #[cfg(not(windows))]
        {
            win.set_position(tauri::PhysicalPosition::new(px, py))
                .is_ok()
        }
    }
}

/// Move the main window flush to the active display's work-area left/right edge.
/// Shared by the post-drag finalizer and the direct `set_peek_edge` command (belly double-click /
/// menu), so both routes use exactly the same platform snap. Returns true when a position was set.
fn snap_window_to_peek_edge(app: &AppHandle, edge: &str) -> bool {
    if edge != "left" && edge != "right" {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(snap) = crate::macos_window::drag_snapshot(app) {
            let screen_pairs: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = snap
                .screens
                .iter()
                .map(|s| (s.frame, s.visible_frame))
                .collect();
            let win_cx = snap.origin_x + snap.width * 0.5;
            let win_cy = snap.origin_y + snap.height * 0.5;
            if let Some(vis) = crate::macos_active_visible_frame(&screen_pairs, win_cx, win_cy) {
                if let Some((sx, sy)) = crate::macos_peek_snap_origin(
                    edge,
                    snap.origin_y,
                    snap.width,
                    snap.height,
                    vis,
                ) {
                    remember_peek_return_origin(app, snap.origin_x, snap.origin_y);
                    crate::macos_window::set_window_origin(app, sx, sy);
                    return true;
                }
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(win) = app.get_webview_window("main") else {
            return false;
        };
        #[cfg(windows)]
        let pet_rect = if crate::win_needs_win7_ulw() {
            crate::win7_layered::get_rect()
        } else {
            match (win.outer_position().ok(), win.outer_size().ok()) {
                (Some(p), Some(s)) => Some((p.x, p.y, s.width as i32, s.height as i32)),
                _ => None,
            }
        };
        #[cfg(target_os = "linux")]
        let pet_rect =
            crate::linux_window_client_rect(&win).map(|(x, y, w, h)| (x, y, w as i32, h as i32));
        #[cfg(all(not(windows), not(target_os = "linux")))]
        let pet_rect = match (win.outer_position().ok(), win.outer_size().ok()) {
            (Some(p), Some(s)) => Some((p.x, p.y, s.width as i32, s.height as i32)),
            _ => None,
        };
        let Some((raw_x, raw_y, raw_w, raw_h)) = pet_rect else {
            return false;
        };
        let ins = bubble_headroom::sanitize_insets_for_window(
            bubble_headroom::insets_phys(app),
            f64::from(raw_w),
            f64::from(raw_h),
        );
        let (pos_x, pos_y, win_w, win_h) = (
            raw_x + ins.left,
            raw_y + ins.top,
            (raw_w - ins.left - ins.right).max(1),
            (raw_h - ins.top).max(1),
        );
        let cx = pos_x + win_w / 2;
        let cy = pos_y + win_h / 2;
        let sf = win.scale_factor().unwrap_or(1.0);
        let (probe_x, probe_y) = crate::get_cursor_pos(sf).unwrap_or((cx, cy));
        let monitors = win.available_monitors().ok().unwrap_or_default();
        let find_mon = |px: i32, py: i32| {
            monitors
                .iter()
                .find(|m| {
                    let mp = m.position();
                    let ms = m.size();
                    px >= mp.x
                        && px < mp.x + ms.width as i32
                        && py >= mp.y
                        && py < mp.y + ms.height as i32
                })
                .cloned()
        };
        let monitor = find_mon(probe_x, probe_y)
            .or_else(|| find_mon(cx, cy))
            .or_else(|| win.current_monitor().ok().flatten())
            .or_else(|| win.primary_monitor().ok().flatten());
        let Some(mon) = monitor else {
            return false;
        };
        let work = mon.work_area();
        let (wx, wy, ww, wh) = if work.size.width > 0 && work.size.height > 0 {
            (
                work.position.x,
                work.position.y,
                work.size.width as i32,
                work.size.height as i32,
            )
        } else {
            let mp = mon.position();
            let ms = mon.size();
            (mp.x, mp.y, ms.width as i32, ms.height as i32)
        };
        let Some((sx_pet, sy_pet)) =
            crate::compute_edge_peek_snap_pos(edge, pos_y, win_w, win_h, wx, wy, ww, wh)
        else {
            return false;
        };
        #[cfg(windows)]
        if crate::win_needs_win7_ulw() {
            remember_peek_return_origin(app, f64::from(pos_x), f64::from(pos_y));
            crate::win7_layered::set_position(sx_pet, sy_pet);
            if crate::win7_layered::is_overlay_active() {
                let _ = win.set_position(tauri::PhysicalPosition::new(sx_pet, sy_pet));
            }
            true
        } else if win
            .set_position(tauri::PhysicalPosition::new(sx_pet, sy_pet))
            .is_ok()
        {
            remember_peek_return_origin(app, f64::from(pos_x), f64::from(pos_y));
            true
        } else {
            false
        }
        #[cfg(not(windows))]
        {
            if win
                .set_position(tauri::PhysicalPosition::new(sx_pet, sy_pet))
                .is_ok()
            {
                remember_peek_return_origin(app, f64::from(pos_x), f64::from(pos_y));
                true
            } else {
                false
            }
        }
    }
}

/// Apply one post-drag / detection result: snap for left/right, or drop the stale origin on
/// `none` (the drag position is the user's, never the pre-peek origin).
pub(crate) fn apply_detected_peek_edge(app: &AppHandle, edge: &str) -> bool {
    if edge == "none" {
        clear_peek_return_origin(app);
        return false;
    }
    snap_window_to_peek_edge(app, edge)
}

#[tauri::command]
pub async fn set_peek_edge(app: AppHandle, edge: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        handover_stage::cancel(&app);
        let clean = match edge.as_str() {
            "left" | "right" => edge,
            _ => "none".to_string(),
        };
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.peek_preview_edge.lock() {
            *guard = "none".to_string();
        }
        if let Ok(mut guard) = state.peek_edge.lock() {
            *guard = clean.clone();
        }
        if clean == "left" || clean == "right" {
            // The belly double-click and the menu both land here; snap immediately through the
            // same function the post-drag finalizer uses.
            let _ = snap_window_to_peek_edge(&app, &clean);
            if bubble_headroom::insets_phys(&app).is_active()
                || bubble_headroom::insets_log(&app).is_active()
            {
                bubble_headroom::collapse(&app);
            }
        } else if clean == "none" {
            // Double-click-head restore. No remembered origin means this window was not snapped by
            // us, so it must not move.
            let _ = restore_peek_return_origin(&app);
        }
        let _ = app.emit("kuro-peek-preview", "none");
        let _ = app.emit("kuro-peek-edge", clean);
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::{clear_return_origin, remember_return_origin, take_return_origin};

    #[test]
    fn first_snap_remembers_and_none_consumes_once() {
        let slot = std::sync::Mutex::new(None);
        remember_return_origin(&slot, 10.0, 20.0);
        remember_return_origin(&slot, 99.0, 88.0);
        assert_eq!(take_return_origin(&slot), Some((10.0, 20.0)));
        assert_eq!(take_return_origin(&slot), None);
    }

    #[test]
    fn no_history_stays_put_and_clear_drops_a_pending_origin() {
        let slot = std::sync::Mutex::new(None);
        assert_eq!(take_return_origin(&slot), None);
        remember_return_origin(&slot, 1.0, 2.0);
        clear_return_origin(&slot);
        assert_eq!(take_return_origin(&slot), None);
    }
}
