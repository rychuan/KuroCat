//! LOCAL FORK — the Spotlight-style agent-chat window above the cat (macOS only).

use std::sync::{Mutex, OnceLock};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub const CHAT_WINDOW_LABEL: &str = "agent-chat";
pub const CHAT_FOCUS_EVENT: &str = "kuro-chat-focus";
pub const CHAT_SHOWN_EVENT: &str = "kuro-chat-shown";
pub const CHAT_WIDTH: f64 = 420.0;
pub const COMPACT_HEIGHT: f64 = 92.0;
pub const MAX_HEIGHT: f64 = 460.0;

/// Room kept between the cat's head and the dialog for the ask card.
const HEAD_GAP: f64 = 96.0;
const BELOW_HEAD_GAP: f64 = 40.0;
const EDGE_MARGIN: f64 = 12.0;
/// Where the head sits in the pet window when no tap point is known (settings "open" button).
const FALLBACK_HEAD_RATIO: f64 = 0.6;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Returns the dialog's top-left corner (physical px) and whether it had to go below the head.
pub(crate) fn place_dialog(anchor: (f64, f64), size: (f64, f64), area: Rect, scale: f64) -> ((f64, f64), bool) {
    let margin = EDGE_MARGIN * scale;
    let min_x = area.x + margin;
    let max_x = (area.x + area.w - size.0 - margin).max(min_x);
    let x = (anchor.0 - size.0 / 2.0).clamp(min_x, max_x);
    let above = anchor.1 - HEAD_GAP * scale - size.1;
    if above >= area.y + margin {
        return ((x, above), false);
    }
    let max_y = (area.y + area.h - size.1 - margin).max(area.y + margin);
    ((x, (anchor.1 + BELOW_HEAD_GAP * scale).min(max_y)), true)
}

fn anchor_store() -> &'static Mutex<Option<(i32, i32)>> {
    static ANCHOR: OnceLock<Mutex<Option<(i32, i32)>>> = OnceLock::new();
    ANCHOR.get_or_init(|| Mutex::new(None))
}

fn main_geometry(app: &AppHandle) -> Result<(PhysicalPosition<i32>, (f64, f64), f64, Rect), String> {
    let main = app.get_webview_window("main").ok_or("pet window is missing")?;
    let position = main.outer_position().map_err(|e| e.to_string())?;
    let size = main.outer_size().map_err(|e| e.to_string())?;
    let scale = main.scale_factor().map_err(|e| e.to_string())?;
    let area = main
        .current_monitor()
        .map_err(|e| e.to_string())?
        .map(|monitor| {
            let work = monitor.work_area();
            Rect { x: work.position.x as f64, y: work.position.y as f64, w: work.size.width as f64, h: work.size.height as f64 }
        })
        .unwrap_or(Rect { x: 0.0, y: 0.0, w: size.width as f64, h: size.height as f64 });
    Ok((position, (size.width as f64, size.height as f64), scale, area))
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(CHAT_WINDOW_LABEL) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, CHAT_WINDOW_LABEL, WebviewUrl::App("agent-chat.html".into()))
        .title("KuroCat Chat")
        .inner_size(CHAT_WIDTH, COMPACT_HEIGHT)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .additional_browser_args(crate::WEBVIEW_BROWSER_ARGS)
        .build()
        .map_err(|e| e.to_string())?;
    let app_for_events = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(focused) = event {
            let _ = app_for_events.emit_to(CHAT_WINDOW_LABEL, CHAT_FOCUS_EVENT, focused);
        }
    });
    #[cfg(target_os = "macos")]
    crate::macos_window::apply_webview_low_memory(&window);
    Ok(window)
}

fn position(app: &AppHandle, window: &WebviewWindow, height: Option<f64>) -> Result<(), String> {
    let (origin, main_size, scale, area) = main_geometry(app)?;
    let stored = *anchor_store().lock().unwrap_or_else(|e| e.into_inner());
    let anchor = stored
        .map(|(x, y)| (x as f64, y as f64))
        .unwrap_or_else(|| (origin.x as f64 + main_size.0 / 2.0, origin.y as f64 + main_size.1 * FALLBACK_HEAD_RATIO));
    let current = window.outer_size().map(|s| s.height as f64 / scale).unwrap_or(COMPACT_HEIGHT);
    let height = height.unwrap_or(current).clamp(COMPACT_HEIGHT, MAX_HEIGHT);
    let ((x, y), _) = place_dialog(anchor, (CHAT_WIDTH * scale, height * scale), area, scale);
    window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32)).map_err(|e| e.to_string())
}

fn show(app: &AppHandle, window: &WebviewWindow, anchor: Option<(f64, f64)>) -> Result<(), String> {
    if let Some((x, y)) = anchor {
        let (origin, _, scale, _) = main_geometry(app)?;
        *anchor_store().lock().unwrap_or_else(|e| e.into_inner()) =
            Some(((origin.x as f64 + x * scale).round() as i32, (origin.y as f64 + y * scale).round() as i32));
    }
    window.set_size(LogicalSize::new(CHAT_WIDTH, COMPACT_HEIGHT)).map_err(|e| e.to_string())?;
    position(app, window, Some(COMPACT_HEIGHT))?;
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    let _ = app.emit_to(CHAT_WINDOW_LABEL, CHAT_SHOWN_EVENT, ());
    Ok(())
}

pub fn toggle(app: &AppHandle, anchor_x: Option<f64>, anchor_y: Option<f64>) -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Err("the Hermes chat window is macOS only".into());
    }
    let window = ensure_window(app)?;
    if window.is_visible().unwrap_or(false) {
        if window.is_focused().unwrap_or(false) {
            hide(app)?;
            return Ok(false);
        }
    }
    show(app, &window, anchor_x.zip(anchor_y))?;
    Ok(true)
}

pub fn hide(app: &AppHandle) -> Result<(), String> {
    match app.get_webview_window(CHAT_WINDOW_LABEL) {
        Some(window) => window.hide().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
pub fn local_chat_toggle(app: AppHandle, anchor_x: Option<f64>, anchor_y: Option<f64>) -> Result<bool, String> {
    toggle(&app, anchor_x, anchor_y)
}

#[tauri::command]
pub fn local_chat_hide(app: AppHandle) -> Result<(), String> {
    hide(&app)
}

#[tauri::command]
pub fn local_chat_resize(app: AppHandle, height: f64) -> Result<(), String> {
    match app.get_webview_window(CHAT_WINDOW_LABEL) {
        Some(window) => {
            let height = height.clamp(COMPACT_HEIGHT, MAX_HEIGHT);
            window.set_size(LogicalSize::new(CHAT_WIDTH, height)).map_err(|e| e.to_string())?;
            position(&app, &window, Some(height))
        }
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 875.0 };
    const SIZE: (f64, f64) = (CHAT_WIDTH, 300.0);

    fn inside(x: f64, y: f64) -> bool {
        x >= AREA.x && y >= AREA.y && x + SIZE.0 <= AREA.x + AREA.w && y + SIZE.1 <= AREA.y + AREA.h
    }

    #[test]
    fn dialog_stays_above_the_head_and_inside_the_screen() {
        for anchor in [(720.0, 800.0), (30.0, 700.0), (1410.0, 700.0)] {
            let ((x, y), below) = place_dialog(anchor, SIZE, AREA, 1.0);
            assert!(!below, "{anchor:?} should fit above");
            assert!(inside(x, y), "{anchor:?} left the work area");
            assert_eq!(y + SIZE.1, anchor.1 - HEAD_GAP);
        }
        assert_eq!(place_dialog((720.0, 800.0), SIZE, AREA, 1.0).0 .0, 720.0 - SIZE.0 / 2.0);
        assert_eq!(place_dialog((30.0, 700.0), SIZE, AREA, 1.0).0 .0, EDGE_MARGIN);
        assert_eq!(place_dialog((1410.0, 700.0), SIZE, AREA, 1.0).0 .0, AREA.w - SIZE.0 - EDGE_MARGIN);
    }

    #[test]
    fn a_head_near_the_top_moves_the_dialog_below_it() {
        let ((x, y), below) = place_dialog((720.0, 60.0), SIZE, AREA, 1.0);
        assert!(below);
        assert!(inside(x, y));
        assert_eq!(y, 60.0 + BELOW_HEAD_GAP);
        let ((_, tall_y), tall_below) = place_dialog((720.0, 60.0), (CHAT_WIDTH, MAX_HEIGHT), AREA, 1.0);
        assert!(tall_below && tall_y + MAX_HEIGHT <= AREA.y + AREA.h);
    }

    #[test]
    fn scale_widens_every_gap() {
        let area = Rect { x: 0.0, y: 50.0, w: 2880.0, h: 1750.0 };
        let size = (CHAT_WIDTH * 2.0, 600.0);
        let ((x, y), below) = place_dialog((2870.0, 1600.0), size, area, 2.0);
        assert!(!below);
        assert_eq!(x, 2880.0 - size.0 - EDGE_MARGIN * 2.0);
        assert_eq!(y, 1600.0 - HEAD_GAP * 2.0 - 600.0);
        assert_eq!(place_dialog((1440.0, 1600.0), size, area, 2.0).0 .0, 1440.0 - size.0 / 2.0);
    }
}
