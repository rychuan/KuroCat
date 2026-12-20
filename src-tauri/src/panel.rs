#![cfg(windows)]

//! Panel window helper for Windows 10/11: prevents Explorer's "Show Desktop" (`Win+D` / taskbar
//! corner Peek) from minimizing KuroCat's `main` and `menu` windows or breaking the 2nd `Win+D`
//! restore toggle.
//!
//! `tao 0.37.x` rewrites `GWL_STYLE` / `GWL_EXSTYLE` on every window-flag update, unconditionally
//! re-adding `WS_CAPTION | WS_SYSMENU` (and `WS_EX_APPWINDOW` when unowned). Explorer's `Win+D`
//! minimizes any visible window carrying `WS_CAPTION` / `WS_SYSMENU` / `WS_EX_APPWINDOW`.
//! Subclassing via `SetWindowSubclass` intercepts `WM_STYLECHANGING` to strip those bits and keep
//! `WS_EX_TOOLWINDOW`, and suppresses non-client titlebar repaint on `WM_NCACTIVATE` (`lparam = -1`).
//!
//! Windows 11 26H2 (Build 26300) Shell compatibility (#287, #324):
//! - Windows Shell transiently cloaks newly shown top-level app windows (`DWM_CLOAKED_SHELL = 2`)
//!   during startup. Mutating an already-visible window in-place to `WS_EX_TOOLWINDOW` while
//!   cloaked can cause Shell to stop tracking it without uncloaking, leaving `cloaked = 2` stuck.
//! - Callers therefore start windows hidden (`visible: false`), attach & restyle BEFORE the first
//!   `show()`; `restyle()` also hides before toggling styles if ever called on a visible window.
//! - As defense-in-depth, `ensure_shell_cloak_guard()` checks the main window shortly after first
//!   show and automatically detaches the panel subclass + restores `v5.2.3`-compatible app styles
//!   (with `skip_taskbar`) if `DWM_CLOAKED_SHELL` ever persists on the current Virtual Desktop.
//!
//! Windows 7/8 ULW presenter (`win7_layered.rs`) already uses `WS_POPUP | WS_EX_TOOLWINDOW`
//! natively, so callers skip `make_panel` when `win_needs_win7_ulw()` is true.
//! Adapted from community PR #75 by LiMuhua (32-bit `i686` compatible via `win_{get,set}_window_long_ptr_w`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::Manager;
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE,
};
use windows_sys::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass, VirtualDesktopManager,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IsIconic, IsWindow, IsWindowVisible, SetWindowPos, ShowWindow, GWL_EXSTYLE, GWL_STYLE,
    STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE,
    SW_SHOWNOACTIVATE, WM_NCACTIVATE, WM_NCDESTROY, WM_STYLECHANGING, WS_CAPTION, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU,
};

use crate::{win_get_window_long_ptr_w, win_set_window_long_ptr_w};

/// Window styles stripped so Explorer's Show Desktop (`Win+D`) never minimizes this panel.
const DROPPED: u32 = WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;

/// Standard `tao` app-window style bits restored if Build 26300 Shell-cloak recovery triggers.
const RESTORED_APP_STYLE: u32 = WS_CAPTION | WS_SYSMENU;

/// DWM `DWMWA_CLOAKED` bitmask flag set when Windows Shell cloaks a window.
pub(crate) const DWM_CLOAKED_SHELL: u32 = 0x2;

/// Unique subclass ID ("KCPN"), distinct from `tao`'s internal subclass IDs.
const ID: usize = 0x4B43_504E;

/// Set of subclassed panel `HWND` values (stored as `isize` for thread-safe lookup).
static ATTACHED: Mutex<Vec<isize>> = Mutex::new(Vec::new());

/// Ensures the startup `DWM_CLOAKED_SHELL` watchdog only spawns once per session.
static SHELL_CLOAK_GUARD_STARTED: AtomicBool = AtomicBool::new(false);

/// Queries raw `DWMWA_CLOAKED` bitflags (`DWM_CLOAKED_APP = 1`, `DWM_CLOAKED_SHELL = 2`,
/// `DWM_CLOAKED_INHERITED = 4`). Returns `None` on Windows 7 or if DWM rejects the query.
pub(crate) fn dwm_cloaked_flags(hwnd: HWND) -> Option<u32> {
    if hwnd.is_null() {
        return None;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            dwattribute: u32,
            pvattribute: *mut std::ffi::c_void,
            cbattribute: u32,
        ) -> i32;
    }
    const DWMWA_CLOAKED: u32 = 14;
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    (hr == 0).then_some(cloaked)
}

/// Queries Windows 10/11 `IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop` via COM.
/// Returns `Some(true/false)` when Explorer tracks the window on a virtual desktop, or `None` on
/// Windows 7/8 or when the window is not tracked as a desktop ApplicationView (e.g. tool windows).
pub(crate) fn is_window_on_current_virtual_desktop(hwnd: HWND) -> Option<bool> {
    if hwnd.is_null() {
        return None;
    }
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };

    #[link(name = "ole32")]
    extern "system" {
        fn CoCreateInstance(
            rclsid: *const GUID,
            punkouter: *mut std::ffi::c_void,
            dwclscontext: u32,
            riid: *const GUID,
            ppv: *mut *mut std::ffi::c_void,
        ) -> i32;
    }

    #[repr(C)]
    struct VirtualDesktopManagerVtbl {
        _query_interface: unsafe extern "system" fn(
            *mut std::ffi::c_void,
            *const GUID,
            *mut *mut std::ffi::c_void,
        ) -> i32,
        _add_ref: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32,
        release: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32,
        is_window_on_current_virtual_desktop:
            unsafe extern "system" fn(*mut std::ffi::c_void, HWND, *mut BOOL) -> i32,
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const IID_IVIRTUAL_DESKTOP_MANAGER: GUID =
        GUID::from_u128(0xa5cd92ff_29be_454c_8d04_d82879fb3f1b);

    unsafe {
        let com_init_ok =
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
        let _guard = ComGuard(com_init_ok);

        let mut obj: *mut std::ffi::c_void = std::ptr::null_mut();
        let hr = CoCreateInstance(
            &VirtualDesktopManager,
            std::ptr::null_mut(),
            CLSCTX_INPROC_SERVER,
            &IID_IVIRTUAL_DESKTOP_MANAGER,
            &mut obj,
        );
        if hr < 0 || obj.is_null() {
            return None;
        }
        let vtbl = *(obj as *const *const VirtualDesktopManagerVtbl);
        let mut on_current: BOOL = 0;
        let query_hr = ((*vtbl).is_window_on_current_virtual_desktop)(obj, hwnd, &mut on_current);
        let _ = ((*vtbl).release)(obj);
        (query_hr >= 0).then_some(on_current != 0)
    }
}

/// Pure decision rule for whether a visible panel window is anomalously stuck in
/// `DWM_CLOAKED_SHELL` and should fall back to standard `v5.2.3`-compatible app window styles.
pub(crate) fn should_recover_shell_cloaked(
    attached: bool,
    is_visible: bool,
    is_iconic: bool,
    display_sleeping: bool,
    cloaked_flags: Option<u32>,
    on_current_virtual_desktop: Option<bool>,
) -> bool {
    if !attached || !is_visible || is_iconic || display_sleeping {
        return false;
    }
    if on_current_virtual_desktop == Some(false) {
        return false;
    }
    cloaked_flags.is_some_and(|flags| (flags & DWM_CLOAKED_SHELL) != 0)
}

/// Converts a borderless Windows 10/11 Tauri window into a `Win+D`-safe tool panel.
/// Dispatches to the window's UI thread as required by `SetWindowSubclass` (executes synchronously
/// inline when already called on Tauri's main thread inside `.setup()`).
pub fn make_panel(window: &tauri::WebviewWindow) {
    let Ok(raw) = window.hwnd() else {
        eprintln!("[kurocat] panel: failed to get HWND, skipping");
        return;
    };
    let value = raw.0 as isize;
    if value == 0 {
        eprintln!("[kurocat] panel: null HWND, skipping");
        return;
    }
    let dispatched = window.run_on_main_thread(move || {
        let hwnd = value as HWND;
        let _ = attach(hwnd);
        restyle(hwnd);
    });
    if let Err(err) = dispatched {
        eprintln!("[kurocat] panel: failed to dispatch to main thread: {err}");
    }
}

/// Installs the panel subclass on `hwnd` (idempotent). Returns `true` if attached.
pub(crate) fn attach(hwnd: HWND) -> bool {
    if hwnd.is_null() {
        return false;
    }
    let value = hwnd as isize;
    {
        let Ok(list) = ATTACHED.lock() else {
            eprintln!("[kurocat] panel: registry lock poisoned");
            return false;
        };
        if list.contains(&value) {
            return true;
        }
    }
    // Register before calling SetWindowSubclass so no synchronous message misses `is_panel`.
    if let Ok(mut list) = ATTACHED.lock() {
        if !list.contains(&value) {
            list.push(value);
        }
    }
    if unsafe { SetWindowSubclass(hwnd, Some(procedure), ID, 0) } == 0 {
        if let Ok(mut list) = ATTACHED.lock() {
            list.retain(|item| *item != value);
        }
        eprintln!("[kurocat] panel: SetWindowSubclass failed");
        return false;
    }
    true
}

/// Immediately applies panel window styles on the UI thread after `attach()`.
/// If called while `hwnd` is already visible, follows Microsoft's Win32 guidance by hiding first
/// (`SW_HIDE`) before toggling `WS_EX_TOOLWINDOW` / `WS_EX_APPWINDOW`, then re-showing with
/// `SW_SHOWNOACTIVATE` so Windows Shell never orphans a `DWM_CLOAKED_SHELL` state (#324).
pub(crate) fn restyle(hwnd: HWND) {
    if hwnd.is_null() {
        return;
    }
    unsafe {
        if IsWindow(hwnd) == 0 {
            return;
        }
        let was_visible = IsWindowVisible(hwnd) != 0;
        if was_visible {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
        let style = win_get_window_long_ptr_w(hwnd, GWL_STYLE);
        let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE);
        let style = style & !(DROPPED as isize);
        let ex = (ex | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
        win_set_window_long_ptr_w(hwnd, GWL_STYLE, style);
        win_set_window_long_ptr_w(hwnd, GWL_EXSTYLE, ex);
        let _ = SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        if was_visible {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = RedrawWindow(
                hwnd,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_FRAME | RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN,
            );
        }
    }
}

/// Removes the panel subclass from `hwnd` and restores `tao`'s standard app window styles
/// (`WS_CAPTION | WS_SYSMENU`, `WS_EX_APPWINDOW`, no `WS_EX_TOOLWINDOW`) through a clean
/// `SW_HIDE -> SetWindowLongPtr -> SW_SHOWNOACTIVATE` cycle so Windows Shell re-registers and
/// uncloaks the window if it ever got stuck in `DWM_CLOAKED_SHELL` (#324).
pub(crate) fn detach_and_restore(hwnd: HWND) -> bool {
    if hwnd.is_null() {
        return false;
    }
    let value = hwnd as isize;
    let was_attached = if let Ok(mut list) = ATTACHED.lock() {
        let had = list.contains(&value);
        list.retain(|item| *item != value);
        had
    } else {
        false
    };
    unsafe {
        if IsWindow(hwnd) == 0 {
            return was_attached;
        }
        if was_attached {
            let _ = RemoveWindowSubclass(hwnd, Some(procedure), ID);
        }
        let was_visible = IsWindowVisible(hwnd) != 0;
        if was_visible {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
        let style = win_get_window_long_ptr_w(hwnd, GWL_STYLE);
        let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE);
        let style = style | (RESTORED_APP_STYLE as isize);
        let ex = (ex & !(WS_EX_TOOLWINDOW as isize)) | (WS_EX_APPWINDOW as isize);
        win_set_window_long_ptr_w(hwnd, GWL_STYLE, style);
        win_set_window_long_ptr_w(hwnd, GWL_EXSTYLE, ex);
        let _ = SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        if was_visible {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = RedrawWindow(
                hwnd,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_FRAME | RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN,
            );
        }
    }
    was_attached
}

/// Spawns a lightweight, one-shot startup guard for `"main"` on Windows 10/11.
/// If `"main"` stays anomalously stuck in `DWM_CLOAKED_SHELL` across two consecutive probes
/// (`1.2s` and `2.0s` after first show) while visible on the current Virtual Desktop, detaches
/// the panel subclass and restores `v5.2.3`-compatible styles (`set_skip_taskbar(true)` +
/// `win_gentle_reassert_topmost`) so the pet is never stranded invisible (#287, #324).
pub fn ensure_shell_cloak_guard(app: &tauri::AppHandle) {
    if crate::win_needs_win7_ulw() {
        return;
    }
    if SHELL_CLOAK_GUARD_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("kuro-shell-cloak-guard".to_string())
        .spawn(move || {
            // Probe at +1200ms and +2000ms (well past Win11 26H2's normal ~600ms startup cloak).
            let mut consecutive_cloaked = 0u8;
            for delay_ms in [1200u64, 800u64] {
                std::thread::sleep(Duration::from_millis(delay_ms));
                if crate::APP_SHUTTING_DOWN.load(Ordering::Acquire) {
                    return;
                }
                let h = handle.clone();
                let (tx, rx) = std::sync::mpsc::sync_channel::<bool>(1);
                let queued = handle.run_on_main_thread(move || {
                    let stuck = check_main_shell_cloaked_on_main(&h);
                    let _ = tx.send(stuck);
                });
                if queued.is_err() {
                    return;
                }
                match rx.recv_timeout(Duration::from_secs(2)) {
                    Ok(true) => {
                        consecutive_cloaked = consecutive_cloaked.saturating_add(1);
                    }
                    _ => {
                        return;
                    }
                }
            }
            if consecutive_cloaked >= 2 {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    recover_main_if_shell_cloaked_on_main(&h);
                });
            }
        });
    if spawned.is_err() {
        SHELL_CLOAK_GUARD_STARTED.store(false, Ordering::Release);
    }
}

fn check_main_shell_cloaked_on_main(app: &tauri::AppHandle) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return false;
    };
    let Ok(raw) = win.hwnd() else {
        return false;
    };
    let hwnd = raw.0 as HWND;
    if hwnd.is_null() {
        return false;
    }
    let (is_visible, is_iconic) = unsafe { (IsWindowVisible(hwnd) != 0, IsIconic(hwnd) != 0) };
    let display_sleeping = crate::input_hook::is_windows_display_sleeping();
    let cloaked = dwm_cloaked_flags(hwnd);
    let on_current_vd = if cloaked.is_some_and(|f| (f & DWM_CLOAKED_SHELL) != 0) {
        is_window_on_current_virtual_desktop(hwnd)
    } else {
        None
    };
    should_recover_shell_cloaked(
        is_panel(hwnd),
        is_visible,
        is_iconic,
        display_sleeping,
        cloaked,
        on_current_vd,
    )
}

fn recover_main_if_shell_cloaked_on_main(app: &tauri::AppHandle) {
    if !check_main_shell_cloaked_on_main(app) {
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let Ok(raw) = win.hwnd() else {
        return;
    };
    let hwnd = raw.0 as HWND;
    let cloaked_before = dwm_cloaked_flags(hwnd).unwrap_or(0);
    eprintln!(
        "[kurocat] panel: persistent DWM_CLOAKED_SHELL (flags=0x{:x}) detected after startup; detaching panel subclass and restoring compatible styles (#324)",
        cloaked_before
    );
    let _ = detach_and_restore(hwnd);
    let _ = win.set_skip_taskbar(true);
    let on_top = app
        .state::<crate::AppState>()
        .settings
        .lock()
        .map(|s| s.always_on_top)
        .unwrap_or(true);
    if on_top {
        crate::win_gentle_reassert_topmost(&win);
    }
}

fn is_panel(hwnd: HWND) -> bool {
    ATTACHED
        .lock()
        .map(|list| list.contains(&(hwnd as isize)))
        .unwrap_or(false)
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if message == WM_NCDESTROY {
        if let Ok(mut list) = ATTACHED.lock() {
            list.retain(|item| *item != hwnd as isize);
        }
    }
    if message == WM_NCACTIVATE && is_panel(hwnd) {
        return unsafe { DefSubclassProc(hwnd, message, wparam, -1) };
    }
    if message == WM_STYLECHANGING && lparam != 0 && is_panel(hwnd) {
        let change = unsafe { &mut *(lparam as *mut STYLESTRUCT) };
        if wparam as i32 == GWL_STYLE {
            change.styleNew &= !DROPPED;
        } else if wparam as i32 == GWL_EXSTYLE {
            change.styleNew = (change.styleNew | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};

    fn create_normal_window() -> HWND {
        let class_name: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "KuroCatPanelTest\0".encode_utf16().collect();
        let style = WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
        unsafe {
            CreateWindowExW(
                WS_EX_APPWINDOW,
                class_name.as_ptr(),
                title.as_ptr(),
                style,
                100,
                100,
                200,
                200,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()),
                std::ptr::null(),
            )
        }
    }

    fn attached_records(hwnd: HWND) -> usize {
        ATTACHED
            .lock()
            .map(|list| list.iter().filter(|item| **item == hwnd as isize).count())
            .unwrap_or(0)
    }

    #[test]
    fn subclass_strips_caption_and_sysmenu_on_style_write() {
        let hwnd = create_normal_window();
        assert!(!hwnd.is_null(), "CreateWindowExW should succeed");
        assert!(attach(hwnd), "panel subclass should attach");
        restyle(hwnd);

        let style = (WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX) as isize;
        unsafe {
            win_set_window_long_ptr_w(hwnd, GWL_STYLE, style);
            win_set_window_long_ptr_w(hwnd, GWL_EXSTYLE, WS_EX_APPWINDOW as isize);

            let got = win_get_window_long_ptr_w(hwnd, GWL_STYLE) as u32;
            assert_eq!(got & DROPPED, 0, "subclass must strip caption/sysmenu/minmax");
            let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) as u32;
            assert_ne!(ex & WS_EX_TOOLWINDOW, 0, "exstyle must include WS_EX_TOOLWINDOW");
            assert_eq!(ex & WS_EX_APPWINDOW, 0, "exstyle must clear WS_EX_APPWINDOW");

            let _ = DestroyWindow(hwnd);
        }
    }

    #[test]
    fn make_panel_is_idempotent() {
        let hwnd = create_normal_window();
        assert!(!hwnd.is_null(), "CreateWindowExW should succeed");
        assert!(attach(hwnd));
        assert!(attach(hwnd));
        assert_eq!(attached_records(hwnd), 1);

        restyle(hwnd);
        unsafe {
            let got = win_get_window_long_ptr_w(hwnd, GWL_STYLE) as u32;
            assert_eq!(got & DROPPED, 0);
            let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) as u32;
            assert_ne!(ex & WS_EX_TOOLWINDOW, 0);
            assert_eq!(ex & WS_EX_APPWINDOW, 0);
            let _ = DestroyWindow(hwnd);
        }
    }

    #[test]
    fn detach_and_restore_removes_subclass_and_restores_app_styles() {
        let hwnd = create_normal_window();
        assert!(!hwnd.is_null(), "CreateWindowExW should succeed");
        assert!(attach(hwnd));
        restyle(hwnd);

        assert!(detach_and_restore(hwnd));
        assert_eq!(attached_records(hwnd), 0);
        assert!(!detach_and_restore(hwnd), "second detach should report false");

        unsafe {
            let got = win_get_window_long_ptr_w(hwnd, GWL_STYLE) as u32;
            assert_ne!(got & WS_CAPTION, 0, "WS_CAPTION should be restored");
            assert_ne!(got & WS_SYSMENU, 0, "WS_SYSMENU should be restored");
            let ex = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) as u32;
            assert_eq!(ex & WS_EX_TOOLWINDOW, 0, "WS_EX_TOOLWINDOW should be cleared");
            assert_ne!(ex & WS_EX_APPWINDOW, 0, "WS_EX_APPWINDOW should be restored");

            // Subclass must no longer strip WS_CAPTION or force WS_EX_TOOLWINDOW.
            win_set_window_long_ptr_w(hwnd, GWL_STYLE, (WS_CAPTION | WS_SYSMENU) as isize);
            win_set_window_long_ptr_w(hwnd, GWL_EXSTYLE, WS_EX_APPWINDOW as isize);
            let got2 = win_get_window_long_ptr_w(hwnd, GWL_STYLE) as u32;
            let ex2 = win_get_window_long_ptr_w(hwnd, GWL_EXSTYLE) as u32;
            assert_ne!(got2 & WS_CAPTION, 0);
            assert_eq!(ex2 & WS_EX_TOOLWINDOW, 0);

            let _ = DestroyWindow(hwnd);
        }
    }

    #[test]
    fn restyle_preserves_hidden_and_visible_states() {
        let hwnd = create_normal_window();
        assert!(!hwnd.is_null());
        assert!(attach(hwnd));

        unsafe {
            assert_eq!(IsWindowVisible(hwnd), 0, "new window starts hidden");
            restyle(hwnd);
            assert_eq!(IsWindowVisible(hwnd), 0, "hidden window must stay hidden after restyle");

            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            assert_ne!(IsWindowVisible(hwnd), 0);
            restyle(hwnd);
            assert_ne!(IsWindowVisible(hwnd), 0, "visible window must stay visible after restyle");
            assert_eq!(
                dwm_cloaked_flags(hwnd).unwrap_or(0) & DWM_CLOAKED_SHELL,
                0,
                "restyled window should not be shell-cloaked"
            );

            let _ = DestroyWindow(hwnd);
        }
    }

    #[test]
    fn should_recover_shell_cloaked_decision_matrix() {
        // Anomalously stuck in DWM_CLOAKED_SHELL while visible & attached on current desktop.
        assert!(should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            Some(DWM_CLOAKED_SHELL),
            Some(true),
        ));
        // Tool windows may return None from IVirtualDesktopManager; still recover when stuck.
        assert!(should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            Some(DWM_CLOAKED_SHELL),
            None,
        ));
        // Legitimately on another virtual desktop -> never touch.
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            Some(DWM_CLOAKED_SHELL),
            Some(false),
        ));
        // Healthy uncloaked or app-cloaked only -> never touch.
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            Some(0),
            Some(true),
        ));
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            Some(1),
            Some(true),
        ));
        // Hidden / minimized / sleeping / detached / unsupported DWM -> never touch.
        assert!(!should_recover_shell_cloaked(
            false,
            true,
            false,
            false,
            Some(DWM_CLOAKED_SHELL),
            Some(true),
        ));
        assert!(!should_recover_shell_cloaked(
            true,
            false,
            false,
            false,
            Some(DWM_CLOAKED_SHELL),
            Some(true),
        ));
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            true,
            false,
            Some(DWM_CLOAKED_SHELL),
            Some(true),
        ));
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            false,
            true,
            Some(DWM_CLOAKED_SHELL),
            Some(true),
        ));
        assert!(!should_recover_shell_cloaked(
            true,
            true,
            false,
            false,
            None,
            Some(true),
        ));
    }
}
