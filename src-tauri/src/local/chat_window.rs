//! LOCAL FORK — the Spotlight-style agent-chat window above the cat (macOS only).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub const CHAT_WINDOW_LABEL: &str = "agent-chat";
pub const CHAT_FOCUS_EVENT: &str = "kuro-chat-focus";
pub const CHAT_SHOWN_EVENT: &str = "kuro-chat-shown";
pub const CHAT_HIDDEN_EVENT: &str = "kuro-chat-hidden";
pub const CHAT_WIDTH: f64 = 408.0;
pub const COMPACT_HEIGHT: f64 = 132.0;
pub const AUTO_MAX_HEIGHT: f64 = 520.0;
pub const MIN_WIDTH: f64 = 320.0;
pub const MIN_MANUAL_HEIGHT: f64 = 160.0;
pub const MAX_WIDTH: f64 = 720.0;
pub const POPOVER_HEIGHT: f64 = 340.0;

const HEAD_GAP: f64 = 40.0;
const BELOW_HEAD_GAP: f64 = 40.0;
const EDGE_MARGIN: f64 = 12.0;
const FALLBACK_HEAD_RATIO: f64 = 0.6;

static PRIVACY_ACTIVE: AtomicBool = AtomicBool::new(false);
static WINDOW_PERSIST_GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn set_privacy_active(app: &AppHandle, active: bool) {
    PRIVACY_ACTIVE.store(active, Ordering::Release);
    if active {
        let _ = hide(app);
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy)]
struct FrozenGeometry {
    anchor: (f64, f64),
    area: Rect,
    scale: f64,
}

pub(crate) fn resolve_anchor(
    origin: (f64, f64),
    main_size: (f64, f64),
    scale: f64,
    offset: Option<(f64, f64)>,
) -> (f64, f64) {
    match offset {
        Some((dx, dy)) => (origin.0 + dx * scale, origin.1 + dy * scale),
        None => (origin.0 + main_size.0 / 2.0, origin.1 + main_size.1 * FALLBACK_HEAD_RATIO),
    }
}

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

pub(crate) fn clamp_pos_to_area(pos: (f64, f64), size: (f64, f64), area: Rect, scale: f64) -> (f64, f64) {
    let margin = EDGE_MARGIN * scale;
    let min_x = area.x + margin;
    let max_x = (area.x + area.w - size.0 - margin).max(min_x);
    let min_y = area.y + margin;
    let max_y = (area.y + area.h - size.1 - margin).max(min_y);
    (pos.0.clamp(min_x, max_x), pos.1.clamp(min_y, max_y))
}

fn anchor_store() -> &'static Mutex<Option<(f64, f64)>> {
    static ANCHOR: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();
    ANCHOR.get_or_init(|| Mutex::new(None))
}

fn frozen_geometry_store() -> &'static Mutex<Option<FrozenGeometry>> {
    static GEOMETRY: OnceLock<Mutex<Option<FrozenGeometry>>> = OnceLock::new();
    GEOMETRY.get_or_init(|| Mutex::new(None))
}

fn custom_pos_store() -> &'static Mutex<Option<(i32, i32)>> {
    static CUSTOM_POS: OnceLock<Mutex<Option<(i32, i32)>>> = OnceLock::new();
    CUSTOM_POS.get_or_init(|| Mutex::new(None))
}

fn programmatic_pos_store() -> &'static Mutex<Option<(i32, i32)>> {
    static PROG_POS: OnceLock<Mutex<Option<(i32, i32)>>> = OnceLock::new();
    PROG_POS.get_or_init(|| Mutex::new(None))
}

fn programmatic_size_store() -> &'static Mutex<Option<(u32, u32)>> {
    static PROG_SIZE: OnceLock<Mutex<Option<(u32, u32)>>> = OnceLock::new();
    PROG_SIZE.get_or_init(|| Mutex::new(None))
}

fn last_size_store() -> &'static Mutex<Option<(u32, u32)>> {
    static LAST_SIZE: OnceLock<Mutex<Option<(u32, u32)>>> = OnceLock::new();
    LAST_SIZE.get_or_init(|| Mutex::new(None))
}

fn consume_expected_pos(expected: &mut Option<(i32, i32)>, pos: (i32, i32)) -> bool {
    expected.take().is_some_and(|(x, y)| (x - pos.0).abs() <= 2 && (y - pos.1).abs() <= 2)
}

fn consume_expected_size(expected: &mut Option<(u32, u32)>, size: (u32, u32)) -> bool {
    expected.take().is_some_and(|(width, height)| width.abs_diff(size.0) <= 2 && height.abs_diff(size.1) <= 2)
}

fn set_window_pos(window: &WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    *programmatic_pos_store().lock().unwrap_or_else(|e| e.into_inner()) = Some((x, y));
    window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
}

fn set_window_size(window: &WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    *programmatic_size_store().lock().unwrap_or_else(|e| e.into_inner()) = Some(((width * scale).round() as u32, (height * scale).round() as u32));
    window.set_size(LogicalSize::new(width, height)).map_err(|e| e.to_string())
}

fn window_work_area(app: &AppHandle, window: &WebviewWindow) -> Result<(f64, Rect), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    if let Ok(Some(monitor)) = window.current_monitor() {
        let work = monitor.work_area();
        return Ok((
            scale,
            Rect { x: work.position.x as f64, y: work.position.y as f64, w: work.size.width as f64, h: work.size.height as f64 },
        ));
    }
    let (_, _, main_scale, area) = main_geometry(app)?;
    Ok((main_scale, area))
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

pub(crate) fn clamp_dimensions(width: f64, height: f64, mode: &str, area: Rect, scale: f64) -> (f64, f64) {
    let max_width = (area.w / scale - EDGE_MARGIN * 2.0).max(MIN_WIDTH).min(MAX_WIDTH);
    let max_height = (area.h / scale - EDGE_MARGIN * 2.0).max(MIN_MANUAL_HEIGHT);
    let (min_height, auto_max) = if mode == "manual" { (MIN_MANUAL_HEIGHT, max_height) } else { (COMPACT_HEIGHT, AUTO_MAX_HEIGHT.min(max_height)) };
    (width.clamp(MIN_WIDTH, max_width), height.clamp(min_height, auto_max.max(min_height)))
}

fn persist_after_debounce() {
    let generation = WINDOW_PERSIST_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        if WINDOW_PERSIST_GENERATION.load(Ordering::SeqCst) == generation {
            crate::local::hermes_acp::persist_chat_config();
        }
    });
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(CHAT_WINDOW_LABEL) {
        return Ok(window);
    }
    let config = crate::local::hermes_acp::window_config();
    let initial_height = if config.height_mode == "manual" { config.height.unwrap_or(COMPACT_HEIGHT).max(MIN_MANUAL_HEIGHT) } else { COMPACT_HEIGHT };
    let window = WebviewWindowBuilder::new(app, CHAT_WINDOW_LABEL, WebviewUrl::App("agent-chat.html".into()))
        .title("KuroCat Chat")
        .inner_size(config.width.max(MIN_WIDTH), initial_height)
        .min_inner_size(MIN_WIDTH, COMPACT_HEIGHT)
        .decorations(false)
        .resizable(true)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .additional_browser_args(crate::WEBVIEW_BROWSER_ARGS)
        .build()
        .map_err(|e| e.to_string())?;
    *last_size_store().lock().unwrap_or_else(|e| e.into_inner()) = window.outer_size().ok().map(|size| (size.width, size.height));
    let app_for_events = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(focused) => {
            if !focused && crate::local::native_picker::is_open() {
                return;
            }
            let _ = app_for_events.emit_to(CHAT_WINDOW_LABEL, CHAT_FOCUS_EVENT, focused);
        }
        WindowEvent::Moved(pos) => {
            let mut expected = programmatic_pos_store().lock().unwrap_or_else(|e| e.into_inner());
            if !consume_expected_pos(&mut expected, (pos.x, pos.y)) {
                *custom_pos_store().lock().unwrap_or_else(|e| e.into_inner()) = Some((pos.x, pos.y));
            }
        }
        WindowEvent::Resized(size) => {
            let previous = last_size_store().lock().unwrap_or_else(|e| e.into_inner()).replace((size.width, size.height));
            let mut expected = programmatic_size_store().lock().unwrap_or_else(|e| e.into_inner());
            if consume_expected_size(&mut expected, (size.width, size.height)) {
                return;
            }
            let scale = app_for_events.get_webview_window(CHAT_WINDOW_LABEL).and_then(|window| window.scale_factor().ok()).unwrap_or(1.0);
            let height_changed = previous.is_some_and(|(_, height)| height.abs_diff(size.height) > 2);
            crate::local::hermes_acp::update_window_config(|config| {
                config.width = size.width as f64 / scale;
                if height_changed {
                    config.height_mode = "manual".into();
                }
                if config.height_mode == "manual" {
                    config.height = Some((size.height as f64 / scale).max(MIN_MANUAL_HEIGHT));
                }
            });
            if let Some(window) = app_for_events.get_webview_window(CHAT_WINDOW_LABEL) {
                if let Ok((_, area)) = window_work_area(&app_for_events, &window) {
                    let config = crate::local::hermes_acp::window_config();
                    let (width, height) = clamp_dimensions(config.width, size.height as f64 / scale, &config.height_mode, area, scale);
                    if (width * scale - size.width as f64).abs() > 2.0 || (height * scale - size.height as f64).abs() > 2.0 {
                        crate::local::hermes_acp::update_window_config(|config| {
                            config.width = width;
                            if config.height_mode == "manual" {
                                config.height = Some(height);
                            }
                        });
                        let _ = set_window_size(&window, width, height);
                    }
                }
            }
            let _ = app_for_events.emit_to(CHAT_WINDOW_LABEL, "kuro-chat-window", crate::local::hermes_acp::window_config());
            persist_after_debounce();
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = hide(&app_for_events);
        }
        _ => {}
    });
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::apply_webview_low_memory(&window);
        crate::macos_window::configure_chat_window(&window);
    }
    Ok(window)
}

fn geometry_for_position(custom: bool, frozen: Option<FrozenGeometry>, current: (f64, Rect)) -> (f64, Rect) {
    if !custom {
        if let Some(frozen) = frozen {
            return (frozen.scale, frozen.area);
        }
    }
    current
}

fn position(app: &AppHandle, window: &WebviewWindow, height: Option<f64>) -> Result<(), String> {
    let custom = *custom_pos_store().lock().unwrap_or_else(|e| e.into_inner());
    let frozen = *frozen_geometry_store().lock().unwrap_or_else(|e| e.into_inner());
    let (scale, area) = geometry_for_position(custom.is_some(), frozen, window_work_area(app, window)?);
    let config = crate::local::hermes_acp::window_config();
    let current = window.outer_size().map(|size| size.height as f64 / scale).unwrap_or(COMPACT_HEIGHT);
    let requested = height.unwrap_or(current);
    let (width, height) = clamp_dimensions(config.width, requested, &config.height_mode, area, scale);
    if let Some((cx, cy)) = custom {
        let (x, y) = clamp_pos_to_area((cx as f64, cy as f64), (width * scale, height * scale), area, scale);
        return set_window_pos(window, x.round() as i32, y.round() as i32);
    }
    let anchor = if let Some(frozen) = frozen {
        frozen.anchor
    } else {
        let (origin, main_size, _, _) = main_geometry(app)?;
        let offset = *anchor_store().lock().unwrap_or_else(|e| e.into_inner());
        resolve_anchor((origin.x as f64, origin.y as f64), main_size, scale, offset)
    };
    let ((x, y), _) = place_dialog(anchor, (width * scale, height * scale), area, scale);
    set_window_pos(window, x.round() as i32, y.round() as i32)
}

fn show(app: &AppHandle, window: &WebviewWindow, anchor: Option<(f64, f64)>) -> Result<(), String> {
    if anchor.is_some() {
        *custom_pos_store().lock().unwrap_or_else(|e| e.into_inner()) = None;
        *anchor_store().lock().unwrap_or_else(|e| e.into_inner()) = anchor;
    } else {
        *anchor_store().lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    let (scale, area) = window_work_area(app, window)?;
    let (origin, main_size, _, _) = main_geometry(app)?;
    let offset = *anchor_store().lock().unwrap_or_else(|e| e.into_inner());
    let resolved_anchor = resolve_anchor((origin.x as f64, origin.y as f64), main_size, scale, offset);
    *frozen_geometry_store().lock().unwrap_or_else(|e| e.into_inner()) = Some(FrozenGeometry { anchor: resolved_anchor, area, scale });
    let config = crate::local::hermes_acp::window_config();
    let current = window.outer_size().map(|size| size.height as f64 / scale).unwrap_or(COMPACT_HEIGHT);
    let requested = if config.height_mode == "manual" { config.height.unwrap_or(current) } else { current };
    let (width, height) = clamp_dimensions(config.width, requested, &config.height_mode, area, scale);
    set_window_size(window, width, height)?;
    position(app, window, Some(height))?;
    #[cfg(target_os = "macos")]
    crate::macos_window::configure_chat_window(window);
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    crate::local::hermes_acp::note_window_visibility(app, true);
    let _ = app.emit_to(CHAT_WINDOW_LABEL, CHAT_SHOWN_EVENT, ());
    Ok(())
}

pub fn toggle(app: &AppHandle, anchor_x: Option<f64>, anchor_y: Option<f64>) -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Err("the Hermes chat window is macOS only".into());
    }
    if PRIVACY_ACTIVE.load(Ordering::Acquire) {
        return Ok(false);
    }
    let window = ensure_window(app)?;
    if window.is_visible().unwrap_or(false) {
        hide(app)?;
        return Ok(false);
    }
    show(app, &window, anchor_x.zip(anchor_y))?;
    Ok(true)
}

pub fn hide(app: &AppHandle) -> Result<(), String> {
    match app.get_webview_window(CHAT_WINDOW_LABEL) {
        Some(window) => {
            window.hide().map_err(|e| e.to_string())?;
            crate::local::hermes_acp::note_window_visibility(app, false);
            let _ = app.emit_to(CHAT_WINDOW_LABEL, CHAT_HIDDEN_EVENT, ());
            *frozen_geometry_store().lock().unwrap_or_else(|e| e.into_inner()) = None;
            Ok(())
        }
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn local_chat_toggle(app: AppHandle, anchor_x: Option<f64>, anchor_y: Option<f64>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || toggle(&app, anchor_x, anchor_y))
        .await
        .map_err(|e| format!("chat toggle task failed: {e}"))?
}

#[tauri::command]
pub fn local_chat_hide(app: AppHandle) -> Result<(), String> {
    hide(&app)
}

#[tauri::command]
pub fn local_chat_resize(app: AppHandle, height: f64) -> Result<(), String> {
    let Some(window) = app.get_webview_window(CHAT_WINDOW_LABEL) else { return Ok(()) };
    let config = crate::local::hermes_acp::window_config();
    if config.height_mode != "auto" {
        return Ok(());
    }
    let (scale, area) = window_work_area(&app, &window)?;
    let (width, height) = clamp_dimensions(config.width, height, "auto", area, scale);
    set_window_size(&window, width, height)?;
    position(&app, &window, Some(height))
}

#[tauri::command]
pub fn local_chat_popover_height(app: AppHandle, height: f64) -> Result<(), String> {
    let Some(window) = app.get_webview_window(CHAT_WINDOW_LABEL) else { return Ok(()) };
    let config = crate::local::hermes_acp::window_config();
    if config.height_mode != "auto" {
        return Ok(());
    }
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let current = window.outer_size().map_err(|e| e.to_string())?;
    let old_height = current.height as f64 / scale;
    if old_height >= height {
        return Ok(());
    }
    let (scale, area) = window_work_area(&app, &window)?;
    let (width, height) = clamp_dimensions(config.width, height, "auto", area, scale);
    let old_pos = window.outer_position().map_err(|e| e.to_string())?;
    let bottom = old_pos.y as f64 + current.height as f64;
    set_window_size(&window, width, height)?;
    let wanted = (old_pos.x as f64, bottom - height * scale);
    let (x, y) = clamp_pos_to_area(wanted, (width * scale, height * scale), area, scale);
    set_window_pos(&window, x.round() as i32, y.round() as i32)
}

pub(crate) fn reset_config(config: &mut crate::local::hermes_acp::ChatWindowConfig) {
    config.width = CHAT_WIDTH;
    config.height_mode = "auto".into();
    config.height = None;
}

#[tauri::command]
pub fn local_chat_reset_size(app: AppHandle) -> Result<(), String> {
    crate::local::hermes_acp::update_window_config(reset_config);
    crate::local::hermes_acp::persist_chat_config();
    let Some(window) = app.get_webview_window(CHAT_WINDOW_LABEL) else { return Ok(()) };
    let (scale, area) = window_work_area(&app, &window)?;
    let current = window.outer_size().map_err(|e| e.to_string())?.height as f64 / scale;
    let (width, height) = clamp_dimensions(CHAT_WIDTH, current, "auto", area, scale);
    set_window_size(&window, width, height)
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
        let ((_, tall_y), tall_below) = place_dialog((720.0, 60.0), (CHAT_WIDTH, AUTO_MAX_HEIGHT), AREA, 1.0);
        assert!(tall_below && tall_y + AUTO_MAX_HEIGHT <= AREA.y + AREA.h);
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

    #[test]
    fn anchor_tracks_pet_movement() {
        assert_eq!(CHAT_WIDTH, 408.0);
        assert_eq!(resolve_anchor((100.0, 200.0), (300.0, 400.0), 2.0, Some((50.0, 60.0))), (200.0, 320.0));
        assert_eq!(resolve_anchor((100.0, 200.0), (300.0, 400.0), 1.0, None), (250.0, 440.0));
    }

    #[test]
    fn shown_geometry_stays_frozen_until_a_custom_drag_takes_over() {
        let frozen = FrozenGeometry { anchor: (100.0, 200.0), area: AREA, scale: 1.0 };
        let current_area = Rect { x: 500.0, y: 500.0, w: 800.0, h: 600.0 };
        let (scale, area) = geometry_for_position(false, Some(frozen), (2.0, current_area));
        assert_eq!(scale, 1.0);
        assert_eq!(area, AREA);
        assert_eq!(frozen.anchor, (100.0, 200.0));
        let (custom_scale, custom_area) = geometry_for_position(true, Some(frozen), (2.0, current_area));
        assert_eq!(custom_scale, 2.0);
        assert_eq!(custom_area, current_area);
    }

    #[test]
    fn clamp_keeps_dragged_position_inside_monitor() {
        assert_eq!(clamp_pos_to_area((300.0, 600.0), (CHAT_WIDTH, 400.0), AREA, 1.0), (300.0, 488.0));
        let second = Rect { x: 1440.0, y: 25.0, w: 1920.0, h: 1055.0 };
        assert_eq!(clamp_pos_to_area((1400.0, 10.0), (CHAT_WIDTH, 200.0), second, 1.0), (1452.0, 37.0));
        assert_eq!(clamp_pos_to_area((3200.0, 1000.0), (CHAT_WIDTH, 200.0), second, 1.0), (2940.0, 868.0));
    }

    #[test]
    fn expected_native_events_are_consumed_once() {
        let mut pos = Some((100, 200));
        assert!(consume_expected_pos(&mut pos, (101, 199)));
        assert_eq!(pos, None);
        assert!(!consume_expected_pos(&mut pos, (101, 199)));
        let mut size = Some((816, 264));
        assert!(consume_expected_size(&mut size, (815, 265)));
        assert_eq!(size, None);
        assert!(!consume_expected_size(&mut size, (815, 265)));
    }

    #[test]
    fn dimensions_cover_three_widths_and_auto_manual_limits() {
        for width in [320.0, 408.0, 560.0] {
            assert_eq!(clamp_dimensions(width, 132.0, "auto", AREA, 1.0), (width, 132.0));
        }
        assert_eq!(clamp_dimensions(1000.0, 900.0, "auto", AREA, 1.0), (720.0, 520.0));
        assert_eq!(clamp_dimensions(560.0, 100.0, "manual", AREA, 1.0), (560.0, 160.0));
        assert_eq!(clamp_dimensions(560.0, 2000.0, "manual", AREA, 1.0), (560.0, 851.0));
    }

    #[test]
    fn reset_restores_width_and_auto_without_touching_position() {
        let mut config = crate::local::hermes_acp::ChatWindowConfig { width: 560.0, height_mode: "manual".into(), height: Some(420.0) };
        reset_config(&mut config);
        assert_eq!(config, crate::local::hermes_acp::ChatWindowConfig::default());
        assert_eq!(COMPACT_HEIGHT, 132.0);
        assert_eq!(POPOVER_HEIGHT, 340.0);
    }
}
