//! LOCAL FORK — Edge-Peek window snapping and in-memory return origin.

use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use crate::{bubble_headroom, handover_stage, visit_guest_window, AppState};

static PEEK_RETURN_ORIGIN: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();
static PEEK_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn peek_lock() -> std::sync::MutexGuard<'static, ()> {
    PEEK_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn origin_slot() -> &'static Mutex<Option<(f64, f64)>> {
    PEEK_RETURN_ORIGIN.get_or_init(|| Mutex::new(None))
}

fn remember_return_origin(slot: &Mutex<Option<(f64, f64)>>, x: f64, y: f64) {
    if let Ok(mut guard) = slot.lock() {
        if guard.is_none() { *guard = Some((x, y)); }
    }
}

fn take_return_origin(slot: &Mutex<Option<(f64, f64)>>) -> Option<(f64, f64)> {
    slot.lock().ok().and_then(|mut guard| guard.take())
}

fn clear_return_origin(slot: &Mutex<Option<(f64, f64)>>) {
    if let Ok(mut guard) = slot.lock() { *guard = None; }
}

fn remember_peek_return_origin(_app: &AppHandle, x: f64, y: f64) {
    remember_return_origin(origin_slot(), x, y);
}

fn take_peek_return_origin(_app: &AppHandle) -> Option<(f64, f64)> {
    take_return_origin(origin_slot())
}

fn clear_origin_locked() {
    clear_return_origin(origin_slot());
}

pub(crate) fn clear_peek_return_origin(_app: &AppHandle) {
    let _guard = peek_lock();
    clear_origin_locked();
}

fn restore_peek_return_origin(app: &AppHandle) -> bool {
    let Some((x, y)) = take_peek_return_origin(app) else { return false; };
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::set_window_origin(app, x, y);
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(win) = app.get_webview_window("main") else { return false; };
        let (px, py) = (x.round() as i32, y.round() as i32);
        #[cfg(windows)]
        if crate::win_needs_win7_ulw() {
            crate::win7_layered::set_position(px, py);
            if crate::win7_layered::is_overlay_active() {
                let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
            }
            return true;
        }
        win.set_position(tauri::PhysicalPosition::new(px, py)).is_ok()
    }
}

type ScreenPairs = [((f64, f64, f64, f64), (f64, f64, f64, f64))];

#[allow(dead_code)]
fn screen_index_at(screens: &ScreenPairs, px: f64, py: f64) -> Option<usize> {
    screens.iter().position(|&((fx, fy, fw, fh), _)| px >= fx && px < fx + fw && py >= fy && py < fy + fh)
}

#[allow(dead_code)]
fn choose_peek_screen(screens: &ScreenPairs, cursor: Option<(f64, f64)>, win_cx: f64, win_cy: f64) -> Option<(usize, bool)> {
    if let Some((cx, cy)) = cursor {
        if let Some(idx) = screen_index_at(screens, cx, cy) { return Some((idx, true)); }
    }
    let vis = crate::macos_active_visible_frame(screens, win_cx, win_cy)?;
    Some((screens.iter().position(|&(_, v)| v == vis)?, false))
}

fn edge_from_cursor_on_screen(cursor_x: f64, vis_x: f64, vis_w: f64) -> &'static str {
    if cursor_x < vis_x + vis_w * 0.5 { "left" } else { "right" }
}

fn peek_edge_from_cursor(cursor: Option<(f64, f64)>, vis: Option<(f64, f64, f64, f64)>) -> String {
    match (cursor, vis) {
        (Some((cx, _)), Some((vx, _, vw, _))) => edge_from_cursor_on_screen(cx, vx, vw).to_string(),
        _ => String::new(),
    }
}

#[tauri::command]
pub async fn peek_edge_for_cursor(app: AppHandle) -> String {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let Some(snap) = crate::macos_window::drag_snapshot(&app) else { return String::new(); };
            let screen_pairs: Vec<_> = snap.screens.iter().map(|s| (s.frame, s.visible_frame)).collect();
            let cursor = crate::input_hook::macos_hook::cursor_pos_points()
                .map(|(x, y)| crate::macos_quartz_to_appkit_point(x, y, snap.primary_height));
            let vis = cursor.and_then(|(cx, cy)| crate::macos_active_visible_frame(&screen_pairs, cx, cy));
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

fn snap_window_to_peek_edge(app: &AppHandle, edge: &str) -> bool {
    if edge != "left" && edge != "right" { return false; }
    #[cfg(target_os = "macos")]
    {
        let Some(snap) = crate::macos_window::drag_snapshot(app) else { return false; };
        let screen_pairs: Vec<_> = snap.screens.iter().map(|s| (s.frame, s.visible_frame)).collect();
        let (win_cx, win_cy) = (snap.origin_x + snap.width * 0.5, snap.origin_y + snap.height * 0.5);
        let cursor = crate::input_hook::macos_hook::cursor_pos_points()
            .map(|(x, y)| crate::macos_quartz_to_appkit_point(x, y, snap.primary_height));
        let Some((idx, _)) = choose_peek_screen(&screen_pairs, cursor, win_cx, win_cy) else { return false; };
        let vis = screen_pairs[idx].1;
        let Some((sx, sy)) = crate::macos_peek_snap_origin(edge, snap.origin_y, snap.width, snap.height, vis) else { return false; };
        remember_peek_return_origin(app, snap.origin_x, snap.origin_y);
        crate::macos_window::set_window_origin(app, sx, sy);
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(win) = app.get_webview_window("main") else { return false; };
        #[cfg(windows)]
        let pet_rect = if crate::win_needs_win7_ulw() {
            crate::win7_layered::get_rect()
        } else {
            win.outer_position().ok().zip(win.outer_size().ok()).map(|(p, s)| (p.x, p.y, s.width as i32, s.height as i32))
        };
        #[cfg(target_os = "linux")]
        let pet_rect = crate::linux_window_client_rect(&win).map(|(x, y, w, h)| (x, y, w as i32, h as i32));
        #[cfg(all(not(windows), not(target_os = "linux")))]
        let pet_rect = win.outer_position().ok().zip(win.outer_size().ok()).map(|(p, s)| (p.x, p.y, s.width as i32, s.height as i32));
        let Some((raw_x, raw_y, raw_w, raw_h)) = pet_rect else { return false; };
        let ins = bubble_headroom::sanitize_insets_for_window(bubble_headroom::insets_phys(app), f64::from(raw_w), f64::from(raw_h));
        let (pos_x, pos_y, win_w, win_h) = (raw_x + ins.left, raw_y + ins.top, (raw_w - ins.left - ins.right).max(1), (raw_h - ins.top).max(1));
        let (cx, cy) = (pos_x + win_w / 2, pos_y + win_h / 2);
        let (probe_x, probe_y) = crate::get_cursor_pos(win.scale_factor().unwrap_or(1.0)).unwrap_or((cx, cy));
        let monitors = win.available_monitors().ok().unwrap_or_default();
        let find_mon = |px: i32, py: i32| {
            monitors.iter().find(|m| {
                let (mp, ms) = (m.position(), m.size());
                px >= mp.x && px < mp.x + ms.width as i32 && py >= mp.y && py < mp.y + ms.height as i32
            }).cloned()
        };
        let Some(mon) = find_mon(probe_x, probe_y).or_else(|| find_mon(cx, cy))
            .or_else(|| win.current_monitor().ok().flatten()).or_else(|| win.primary_monitor().ok().flatten()) else { return false; };
        let work = mon.work_area();
        let (wx, wy, ww, wh) = if work.size.width > 0 && work.size.height > 0 {
            (work.position.x, work.position.y, work.size.width as i32, work.size.height as i32)
        } else {
            let (mp, ms) = (mon.position(), mon.size());
            (mp.x, mp.y, ms.width as i32, ms.height as i32)
        };
        let Some((sx_pet, sy_pet)) = crate::compute_edge_peek_snap_pos(edge, pos_y, win_w, win_h, wx, wy, ww, wh) else { return false; };
        #[cfg(windows)]
        if crate::win_needs_win7_ulw() {
            remember_peek_return_origin(app, f64::from(pos_x), f64::from(pos_y));
            crate::win7_layered::set_position(sx_pet, sy_pet);
            if crate::win7_layered::is_overlay_active() { let _ = win.set_position(tauri::PhysicalPosition::new(sx_pet, sy_pet)); }
            return true;
        }
        if win.set_position(tauri::PhysicalPosition::new(sx_pet, sy_pet)).is_ok() {
            remember_peek_return_origin(app, f64::from(pos_x), f64::from(pos_y));
            true
        } else {
            false
        }
    }
}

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
        let clean = match edge.as_str() { "left" | "right" => edge, _ => "none".to_string() };
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.peek_preview_edge.lock() { *guard = "none".to_string(); }
        let remembered = if clean == "left" || clean == "right" { snap_window_to_peek_edge(&app, &clean) } else { false };
        if let Ok(mut guard) = state.peek_edge.lock() { *guard = if remembered { clean.clone() } else { "none".to_string() }; }
        if remembered {
            if bubble_headroom::insets_phys(&app).is_active() || bubble_headroom::insets_log(&app).is_active() { bubble_headroom::collapse(&app); }
        } else if clean == "none" {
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
    use super::*;

    #[test]
    fn return_origin_screen_choice_and_cursor_half() {
        let slot = Mutex::new(None);
        assert_eq!(take_return_origin(&slot), None);
        remember_return_origin(&slot, 10.0, 20.0);
        remember_return_origin(&slot, 99.0, 88.0);
        assert_eq!(take_return_origin(&slot), Some((10.0, 20.0)));
        assert_eq!(take_return_origin(&slot), None);
        remember_return_origin(&slot, 1.0, 2.0);
        clear_return_origin(&slot);
        assert_eq!(take_return_origin(&slot), None);

        let screens = [((0.0, 0.0, 100.0, 100.0), (0.0, 0.0, 100.0, 90.0)), ((200.0, 0.0, 100.0, 100.0), (200.0, 0.0, 100.0, 90.0))];
        assert_eq!(choose_peek_screen(&screens, Some((250.0, 50.0)), 50.0, 50.0), Some((1, true)));
        assert_eq!(choose_peek_screen(&screens, None, 50.0, 50.0), Some((0, false)));
        assert_eq!(choose_peek_screen(&screens, Some((150.0, 50.0)), 50.0, 50.0), Some((0, false)));

        assert_eq!((edge_from_cursor_on_screen(99.0, 0.0, 200.0), edge_from_cursor_on_screen(100.0, 0.0, 200.0), edge_from_cursor_on_screen(101.0, 0.0, 200.0)), ("left", "right", "right"));
        assert_eq!(peek_edge_from_cursor(Some((150.0, 0.0)), Some((0.0, 0.0, 200.0, 90.0))), "right");
        assert_eq!((peek_edge_from_cursor(None, Some((0.0, 0.0, 200.0, 90.0))), peek_edge_from_cursor(Some((150.0, 0.0)), None)), (String::new(), String::new()));
    }

    #[test]
    fn peek_lock_serializes_critical_sections() {
        let order = std::sync::Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let first = order.clone();
        let t1 = std::thread::spawn(move || { let _g = peek_lock(); std::thread::sleep(std::time::Duration::from_millis(40)); first.lock().unwrap().push("left"); });
        std::thread::sleep(std::time::Duration::from_millis(10));
        let second = order.clone();
        let t2 = std::thread::spawn(move || { let _g = peek_lock(); second.lock().unwrap().push("none"); });
        t1.join().unwrap();
        t2.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["left", "none"]);
    }
}
