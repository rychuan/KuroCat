//! LOCAL FORK — Edge-Peek window snapping and the peek return origin.
//!
//! Rounds 105–111 own the whole native Edge-Peek half: the shared left/right window snap, the
//! in-memory origin restored by `set_peek_edge("none")`, the peek lock, the cursor-screen choice
//! and the `peek_edge_for_cursor` direction command. Keeping it here means upstream's `lib.rs`
//! only carries its existing call sites:
//!
//!   - `invoke_handler`: `set_peek_edge` and `peek_edge_for_cursor`
//!   - `clear_peek_state`: `clear_peek_return_origin(app)`
//!   - `finalize_peek_edge_for_app`: `apply_detected_peek_edge(app, &detected)`
//!
//! Behaviour: the first successful snap remembers the window origin, later snaps keep it, `none`
//! restores it once, and a drag-out (`detected == "none"`) drops it without moving the window.
//! Direction comes from the cursor's current screen (window-centre fallback); `main.ts` falls back
//! to its clientX half-window rule when the command cannot tell.
//!
//! See LOCAL_FORK.md for the merge rules.

use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager};

use crate::{bubble_headroom, handover_stage, visit_guest_window, AppState};

/// First successful snap's window origin. Single main window, so a process-wide static is enough
/// (same pattern as `local/bubble_hit.rs`); it is never written to settings.
static PEEK_RETURN_ORIGIN: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();
/// Round 109: one lock for the three peek-state entry points, so a `left` snap and a `none`
/// restore from the same frame cannot interleave. Poisoning is recovered, never panicked.
static PEEK_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn peek_lock() -> std::sync::MutexGuard<'static, ()> {
    PEEK_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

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
fn clear_origin_locked() {
    clear_return_origin(origin_slot());
}

pub(crate) fn clear_peek_return_origin(_app: &AppHandle) {
    let _guard = peek_lock();
    clear_origin_locked();
}

/// Put the window back where the first peek snap found it. Consumes the memory slot.
fn restore_peek_return_origin(app: &AppHandle) -> bool {
    let origin = take_peek_return_origin(app);
    let Some((x, y)) = origin else {
        return false;
    };
    let moved;
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::set_window_origin(app, x, y);
        moved = true;
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(win) = app.get_webview_window("main") {
            let (px, py) = (x.round() as i32, y.round() as i32);
            #[cfg(windows)]
            {
                if crate::win_needs_win7_ulw() {
                    crate::win7_layered::set_position(px, py);
                    if crate::win7_layered::is_overlay_active() {
                        let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                    }
                    moved = true;
                } else {
                    moved = win
                        .set_position(tauri::PhysicalPosition::new(px, py))
                        .is_ok();
                }
            }
            #[cfg(not(windows))]
            {
                moved = win
                    .set_position(tauri::PhysicalPosition::new(px, py))
                    .is_ok();
            }
        } else {
            moved = false;
        }
    }
    moved
}

type ScreenPairs = [((f64, f64, f64, f64), (f64, f64, f64, f64))];

/// Index of the screen whose (AppKit) frame contains the point, if any.
#[allow(dead_code)]
fn screen_index_at(screens: &ScreenPairs, px: f64, py: f64) -> Option<usize> {
    screens.iter().position(|&((fx, fy, fw, fh), _)| {
        px >= fx && px < fx + fw && py >= fy && py < fy + fh
    })
}

/// The render screen for a peek: the cursor's screen first, then the window centre (keeping the
/// existing nearest-screen fallback). The bool says whether the cursor chose it.
#[allow(dead_code)]
fn choose_peek_screen(
    screens: &ScreenPairs,
    cursor: Option<(f64, f64)>,
    win_cx: f64,
    win_cy: f64,
) -> Option<(usize, bool)> {
    if let Some((cx, cy)) = cursor {
        if let Some(idx) = screen_index_at(screens, cx, cy) {
            return Some((idx, true));
        }
    }
    let vis = crate::macos_active_visible_frame(screens, win_cx, win_cy)?;
    let idx = screens.iter().position(|&(_, v)| v == vis)?;
    Some((idx, false))
}

/// Round 111: which half of the cursor screen's visibleFrame the cursor is on. The midpoint
/// itself belongs to the right half (the same `<` split the old clientX rule used).
fn edge_from_cursor_on_screen(cursor_x: f64, vis_x: f64, vis_w: f64) -> &'static str {
    if cursor_x < vis_x + vis_w * 0.5 {
        "left"
    } else {
        "right"
    }
}

/// `""` means "cannot tell"; the frontend then falls back to its clientX half-window rule.
fn peek_edge_from_cursor(
    cursor: Option<(f64, f64)>,
    vis: Option<(f64, f64, f64, f64)>,
) -> String {
    match (cursor, vis) {
        (Some((cx, _)), Some((vx, _, vw, _))) => {
            edge_from_cursor_on_screen(cx, vx, vw).to_string()
        }
        _ => String::new(),
    }
}

/// The belly double-click asks the cursor's current screen which side to peek to. On a platform
/// without the AppKit cursor/screens (or with no cursor/screen) it returns `""`.
#[tauri::command]
pub async fn peek_edge_for_cursor(app: AppHandle) -> String {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let Some(snap) = crate::macos_window::drag_snapshot(&app) else {
                return String::new();
            };
            let screen_pairs: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = snap
                .screens
                .iter()
                .map(|s| (s.frame, s.visible_frame))
                .collect();
            let cursor = crate::input_hook::macos_hook::cursor_pos_points()
                .map(|(x, y)| crate::macos_quartz_to_appkit_point(x, y, snap.primary_height));
            let vis = cursor.and_then(|(cx, cy)| {
                crate::macos_active_visible_frame(&screen_pairs, cx, cy)
            });
            peek_edge_from_cursor(cursor, vis)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = app;
            String::new()
        }
    })
    .await
    .unwrap_or_default()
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
        let Some(snap) = crate::macos_window::drag_snapshot(app) else {
            return false;
        };
        let screen_pairs: Vec<((f64, f64, f64, f64), (f64, f64, f64, f64))> = snap
            .screens
            .iter()
            .map(|s| (s.frame, s.visible_frame))
            .collect();
        let win_cx = snap.origin_x + snap.width * 0.5;
        let win_cy = snap.origin_y + snap.height * 0.5;
        let cursor_appkit = crate::input_hook::macos_hook::cursor_pos_points()
            .map(|(x, y)| crate::macos_quartz_to_appkit_point(x, y, snap.primary_height));
        let Some((screen_idx, _)) =
            choose_peek_screen(&screen_pairs, cursor_appkit, win_cx, win_cy)
        else {
            return false;
        };
        let vis = screen_pairs[screen_idx].1;
        let Some((sx, sy)) =
            crate::macos_peek_snap_origin(edge, snap.origin_y, snap.width, snap.height, vis)
        else {
            return false;
        };
        remember_peek_return_origin(app, snap.origin_x, snap.origin_y);
        crate::macos_window::set_window_origin(app, sx, sy);
        true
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
    let _guard = peek_lock();
    if edge == "none" {
        clear_origin_locked();
        return false;
    }
    snap_window_to_peek_edge(app, edge)
}

#[tauri::command]
pub async fn set_peek_edge(app: AppHandle, edge: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _guard = peek_lock();
        handover_stage::cancel(&app);
        let clean = match edge.as_str() {
            "left" | "right" => edge,
            _ => "none".to_string(),
        };
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.peek_preview_edge.lock() {
            *guard = "none".to_string();
        }
        // Remember the edge only once the window has really moved there. Recorded first, a snap
        // that failed left the pet behaving as "peeked" (the scale grip anchoring itself to the
        // edge) while the window had stayed put (audit of local/5.3.1-2).
        let mut remembered = false;
        if clean == "left" || clean == "right" {
            // The belly double-click and the menu both land here; snap immediately through the
            // same function the post-drag finalizer uses.
            remembered = snap_window_to_peek_edge(&app, &clean);
        }
        if let Ok(mut guard) = state.peek_edge.lock() {
            *guard = if remembered { clean.clone() } else { "none".to_string() };
        }
        if remembered {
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
        let _ = visit_guest_window::sync_if_docked(&app, None);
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

    #[test]
    fn cursor_screen_wins_and_window_centre_is_the_fallback() {
        let screens = [
            ((0.0, 0.0, 100.0, 100.0), (0.0, 0.0, 100.0, 90.0)),
            ((200.0, 0.0, 100.0, 100.0), (200.0, 0.0, 100.0, 90.0)),
        ];
        // Window centre is on A, cursor is on B → B wins and its visibleFrame is chosen.
        let (idx, used_cursor) =
            super::choose_peek_screen(&screens, Some((250.0, 50.0)), 50.0, 50.0).unwrap();
        assert_eq!((idx, used_cursor), (1, true));
        assert_eq!(screens[idx].1, (200.0, 0.0, 100.0, 90.0));
        // No cursor / cursor in the gap → window-centre fallback.
        assert_eq!(
            super::choose_peek_screen(&screens, None, 50.0, 50.0),
            Some((0, false))
        );
        assert_eq!(
            super::choose_peek_screen(&screens, Some((150.0, 50.0)), 50.0, 50.0),
            Some((0, false))
        );
    }

    #[test]
    fn cursor_half_and_empty_fallback() {
        assert_eq!(super::edge_from_cursor_on_screen(99.0, 0.0, 200.0), "left");
        assert_eq!(super::edge_from_cursor_on_screen(100.0, 0.0, 200.0), "right");
        assert_eq!(super::edge_from_cursor_on_screen(101.0, 0.0, 200.0), "right");
        assert_eq!(
            super::peek_edge_from_cursor(Some((150.0, 0.0)), Some((0.0, 0.0, 200.0, 90.0))),
            "right"
        );
        assert_eq!(super::peek_edge_from_cursor(None, Some((0.0, 0.0, 200.0, 90.0))), "");
        assert_eq!(super::peek_edge_from_cursor(Some((150.0, 0.0)), None), "");
    }

    #[test]
    fn peek_lock_serializes_critical_sections() {
        use std::sync::Arc;
        use std::time::Duration;
        let order = Arc::new(std::sync::Mutex::new(Vec::<&'static str>::new()));
        let first = order.clone();
        let t1 = std::thread::spawn(move || {
            let _guard = super::peek_lock();
            std::thread::sleep(Duration::from_millis(40));
            first.lock().unwrap().push("left");
        });
        std::thread::sleep(Duration::from_millis(10));
        let second = order.clone();
        let t2 = std::thread::spawn(move || {
            let _guard = super::peek_lock();
            second.lock().unwrap().push("none");
        });
        t1.join().unwrap();
        t2.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["left", "none"]);
    }

}
