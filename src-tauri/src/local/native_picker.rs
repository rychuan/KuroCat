use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

static PICKER_OPEN: AtomicBool = AtomicBool::new(false);

pub fn is_open() -> bool {
    PICKER_OPEN.load(Ordering::Acquire)
}

fn should_restore_picker_focus(window_visible: bool) -> bool {
    window_visible
}

struct PickerGuard;

impl PickerGuard {
    fn acquire() -> Result<Self, String> {
        PICKER_OPEN
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| "a native picker is already open".to_string())
    }
}

impl Drop for PickerGuard {
    fn drop(&mut self) {
        PICKER_OPEN.store(false, Ordering::Release);
    }
}

#[cfg(target_os = "macos")]
async fn pick(app: AppHandle, initial_directory: Option<String>, directory: bool) -> Result<Vec<String>, String> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSModalPanelWindowLevel, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSString, NSURL};
    use tokio::sync::oneshot;

    let _guard = PickerGuard::acquire()?;
    let (tx, rx) = oneshot::channel::<Vec<String>>();
    let sender = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let app_for_callback = app.clone();
    app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            PICKER_OPEN.store(false, Ordering::Release);
            return;
        };
        let panel = NSOpenPanel::openPanel(mtm);
        panel.setCanChooseFiles(!directory);
        panel.setCanChooseDirectories(directory);
        panel.setAllowsMultipleSelection(!directory);
        if let Some(path) = initial_directory.as_deref().filter(|path| !path.is_empty()) {
            panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(path))));
        }
        #[allow(deprecated)]
        NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
        panel.setLevel(NSModalPanelWindowLevel + 1);
        panel.orderFrontRegardless();
        let panel_for_callback = panel.clone();
        let handler = RcBlock::new(move |result| {
            let paths = if result == NSModalResponseOK {
                panel_for_callback
                    .URLs()
                    .iter()
                    .filter_map(|url| url.path().map(|path| path.to_string()))
                    .collect()
            } else {
                Vec::new()
            };
            if let Some(window) = app_for_callback.get_webview_window(super::chat_window::CHAT_WINDOW_LABEL) {
                if should_restore_picker_focus(window.is_visible().unwrap_or(false)) {
                    let _ = window.set_focus();
                }
            }
            PICKER_OPEN.store(false, Ordering::Release);
            if let Some(sender) = sender.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = sender.send(paths);
            }
        });
        panel.beginWithCompletionHandler(&handler);
        panel.setLevel(NSModalPanelWindowLevel + 1);
        panel.orderFrontRegardless();
    })
    .map_err(|e| format!("could not schedule native picker: {e}"))?;
    rx.await.map_err(|_| "native picker closed without a result".to_string())
}

#[cfg(not(target_os = "macos"))]
async fn pick(_app: AppHandle, _initial_directory: Option<String>, _directory: bool) -> Result<Vec<String>, String> {
    Err("native picker is macOS only".into())
}

#[tauri::command]
pub async fn local_chat_pick_files(app: AppHandle, initial_directory: Option<String>) -> Result<Vec<String>, String> {
    pick(app, initial_directory, false).await
}

#[tauri::command]
pub async fn local_chat_pick_directory(app: AppHandle, initial_directory: Option<String>) -> Result<Option<String>, String> {
    Ok(pick(app, initial_directory, true).await?.into_iter().next())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_guard_rejects_reentry_and_releases() {
        PICKER_OPEN.store(false, Ordering::Release);
        let guard = PickerGuard::acquire().expect("first picker");
        assert!(is_open());
        assert!(PickerGuard::acquire().is_err());
        drop(guard);
        assert!(!is_open());
        assert!(PickerGuard::acquire().is_ok());
    }

    #[test]
    fn picker_focus_is_restored_only_while_chat_is_visible() {
        assert!(should_restore_picker_focus(true));
        assert!(!should_restore_picker_focus(false));
    }
}
