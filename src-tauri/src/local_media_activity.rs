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
//! One signal is not enough: Apple Music keeps the output device open while it is *paused*, so
//! the device flag alone would leave the cans on for a paused track (measured on this machine:
//! `runningSomewhere=1` with Music paused). The Now Playing service answers the missing half —
//! `MRMediaRemoteGetNowPlayingApplicationIsPlaying` returns false while paused — so the two are
//! composed: no device activity means silence; device activity plus a paused/absent session means
//! silence; anything unknown (an app that publishes no session, or a future macOS that refuses
//! the private framework) keeps the device answer, so unusual players still work.
//!
//! MediaRemote is a private framework, reached through `dlopen` and guarded at every step: if it
//! ever disappears, the module degrades to the device flag instead of breaking the pet.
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

/// `MRMediaRemoteGetNowPlayingApplicationIsPlaying`, or `None` when it cannot answer.
///
/// Private framework: loaded lazily, and every failure mode (missing symbol, no session, a
/// handler that never fires) becomes `None`, which the caller reads as "keep the device answer".
fn now_playing_is_playing() -> Option<bool> {
    use std::ffi::{c_char, c_void, CString};
    use std::sync::mpsc;
    use std::time::Duration;

    type IsPlayingFn = unsafe extern "C" fn(*mut c_void, *mut c_void);

    #[link(name = "System")]
    extern "C" {
        fn dlopen(path: *const c_char, mode: i32) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn dispatch_get_global_queue(identifier: isize, flags: u64) -> *mut c_void;
    }
    let path = CString::new("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote").ok()?;
    // RTLD_NOW = 2; the framework is already mapped if any media app is running.
    let handle = unsafe { dlopen(path.as_ptr(), 2) };
    if handle.is_null() {
        return None;
    }
    let symbol = CString::new("MRMediaRemoteGetNowPlayingApplicationIsPlaying").ok()?;
    let function = unsafe { dlsym(handle, symbol.as_ptr()) };
    if function.is_null() {
        return None;
    }
    let is_playing: IsPlayingFn = unsafe { std::mem::transmute(function) };
    let queue = unsafe { dispatch_get_global_queue(0, 0) };
    if queue.is_null() {
        return None;
    }

    let (sender, receiver) = mpsc::channel::<u8>();
    let block = block2::RcBlock::new(move |playing: u8| {
        let _ = sender.send(playing);
    });
    unsafe {
        is_playing(queue, &*block as *const _ as *mut c_void);
    }
    // A media app answers in microseconds; the timeout only guards a hung or absent session.
    match receiver.recv_timeout(Duration::from_millis(400)) {
        Ok(value) => Some(value != 0),
        Err(_) => None,
    }
}

/// Combines the two signals; split out so the rule is unit-tested without any audio.
pub(crate) fn compose_media_active(device_running: bool, now_playing: Option<bool>) -> bool {
    if !device_running {
        return false;
    }
    match now_playing {
        // The device is open but nothing is playing: a paused track, a muted tab, or a stream a
        // media app is holding open. Treat it as silence.
        Some(false) => false,
        // Playing, or unknown (no session published): believe the device.
        Some(true) | None => true,
    }
}

/// The current answer, for the frontend to pull once after it subscribes.
///
/// The poller only emits *transitions*, so a machine already playing music when the window loads
/// would never report anything: the first emit happens before the webview listens. The frontend
/// therefore reads this once at startup, the same way it pulls `get_game_active`.
#[tauri::command]
pub fn local_media_active() -> bool {
    media_active_now()
}

/// Whether the person is actually listening to something right now.
pub fn media_active_now() -> bool {
    let device = output_running_somewhere();
    if !device {
        // Fast path, and the common case: nothing holds the output device at all.
        return false;
    }
    compose_media_active(device, now_playing_is_playing())
}

/// Polls the raw device state and emits `kuro-media-active` whenever it changes.
///
/// Only transitions are emitted, so a quiet machine costs one property read every 1.5 s and no
/// events at all once the frontend knows the current state.
pub fn spawn_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = media_active_now();
        let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": last }));
        loop {
            std::thread::sleep(Duration::from_millis(1500));
            let now = media_active_now();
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

    #[test]
    fn paused_playback_reads_as_silence() {
        // The bug this fixes: Music keeps the device running while paused.
        assert_eq!(compose_media_active(true, Some(false)), false);
        assert_eq!(compose_media_active(true, Some(true)), true);
        assert_eq!(compose_media_active(false, Some(true)), false, "no device, no sound");
        // A player that publishes no Now Playing session still counts on the device signal.
        assert_eq!(compose_media_active(true, None), true);
        assert_eq!(compose_media_active(false, None), false);
    }

    /// Dlopens MediaRemote and waits for the block to fire: the whole plumbing (symbol,
    /// dispatch queue, `RcBlock` callback) either works or is honestly unavailable.
    #[test]
    fn the_now_playing_service_answers() {
        match now_playing_is_playing() {
            Some(playing) => eprintln!("now playing reports playing={playing}"),
            None => eprintln!("skipping: the Now Playing service did not answer on this machine"),
        }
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
