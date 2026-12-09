//! LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
//!
//! "Is anything actually playing through the speakers or headphones right now?" — asked of
//! CoreAudio every 1.5 s, so the cat can put its gaming headphones on while music or a video
//! plays instead of only while a game is detected (upstream's `auto` means game/gamepad).
//!
//! Why this property: `kAudioDevicePropertyDeviceIsRunningSomewhere` on the default output device
//! answers "does any process hold this device open and running IO". It needs no permission at all
//! (unlike screen or audio capture), costs a property read, and has existed since 10.5. It cannot
//! tell which app is playing — that needs the per-process HAL API of macOS 14.4+, which is the
//! next step if the debounced signal turns out too coarse.
//!
//! The debounce (2 s before wearing, 6 s of silence before taking them off) lives in
//! `src/localMediaPolicy.ts`, not here: this module only reports the raw transition, and the
//! frontend decides. Kept apart so the timing rules stay unit-testable without audio.

#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

/// Event the frontend listens to; the payload is `{ "active": bool }`.
pub const MEDIA_EVENT: &str = "kuro-media-active";

const SYSTEM_OBJECT: u32 = 1;

const fn fourcc(bytes: [u8; 4]) -> u32 {
    u32::from_be_bytes(bytes)
}

const SCOPE_GLOBAL: u32 = fourcc(*b"glob");
const ELEMENT_MAIN: u32 = 0;
const PROP_DEFAULT_OUTPUT_DEVICE: u32 = fourcc(*b"dOut");
const PROP_DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(*b"gone");

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyData(
        object_id: u32,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        data_size: *mut u32,
        out_data: *mut c_void,
    ) -> i32;
}

fn read_u32(object_id: u32, selector: u32) -> Option<u32> {
    let address = AudioObjectPropertyAddress {
        selector,
        scope: SCOPE_GLOBAL,
        element: ELEMENT_MAIN,
    };
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            object_id,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            &mut value as *mut u32 as *mut c_void,
        )
    };
    if status == 0 && size as usize == std::mem::size_of::<u32>() {
        Some(value)
    } else {
        None
    }
}

/// The output device macOS would use right now (re-read every poll: AirPods connecting or a
/// monitor waking up must not leave us watching the previous device).
fn default_output_device() -> Option<u32> {
    read_u32(SYSTEM_OBJECT, PROP_DEFAULT_OUTPUT_DEVICE).filter(|id| *id != 0)
}

/// Whether the current default output device is running IO for at least one process.
pub fn output_running_somewhere() -> bool {
    let Some(device) = default_output_device() else {
        return false;
    };
    read_u32(device, PROP_DEVICE_IS_RUNNING_SOMEWHERE).unwrap_or(0) != 0
}

/// The current answer, for the frontend to pull once after it subscribes.
///
/// The poller only emits *transitions*, so a machine already playing music when the window loads
/// would never report anything: the first emit happens before the webview listens. The frontend
/// therefore reads this once at startup, the same way it pulls `get_game_active`.
#[tauri::command]
pub fn local_media_active() -> bool {
    output_running_somewhere()
}

/// Polls the raw device state and emits `kuro-media-active` whenever it changes.
///
/// Only transitions are emitted, so a quiet machine costs one property read every 1.5 s and no
/// events at all once the frontend knows the current state.
pub fn spawn_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = output_running_somewhere();
        let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": last }));
        loop {
            std::thread::sleep(Duration::from_millis(1500));
            let now = output_running_somewhere();
            if now != last {
                last = now;
                let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": now }));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads the property once so a broken FFI signature fails the build's test run rather than
    /// showing up as "the cat never wears headphones" weeks later.
    #[test]
    fn reads_the_default_output_device() {
        let device = default_output_device();
        assert!(device.is_some(), "no default output device reported");
        // The value is whatever the machine is doing right now; only the read has to succeed.
        let _ = output_running_somewhere();
    }

    /// Plays a real sound and watches the property flip. Skipped when something is already
    /// playing (the owner's own music would make the "goes quiet" half meaningless).
    #[test]
    fn playing_audio_is_visible_in_the_property() {
        if output_running_somewhere() {
            eprintln!("skipping: audio already running on this machine");
            return;
        }
        let mut child = match std::process::Command::new("/usr/bin/afplay")
            .arg("/System/Library/Sounds/Glass.aiff")
            .arg("/System/Library/Sounds/Glass.aiff")
            .arg("/System/Library/Sounds/Glass.aiff")
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                eprintln!("skipping: could not start afplay ({error})");
                return;
            }
        };
        let mut seen = false;
        for _ in 0..12 {
            std::thread::sleep(Duration::from_millis(120));
            if output_running_somewhere() {
                seen = true;
                break;
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        assert!(seen, "playing audio never showed up in the output device property");
    }
}
