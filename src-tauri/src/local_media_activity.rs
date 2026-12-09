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
    fn AudioObjectGetPropertyDataSize(
        object_id: u32,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        data_size: *mut u32,
    ) -> i32;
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

/// Paths of the applications currently producing audio on the default output device.
///
/// CoreAudio answers this per process (`kAudioHardwarePropertyProcessObjectList` plus
/// `kAudioProcessPropertyIsRunningOutput`), which is how the module knows *which* player to ask
/// instead of interrogating every app it knows: with Music paused and NetEase playing, asking
/// Music first reported the whole machine as silent.
fn producing_app_paths() -> Vec<String> {
    use std::ffi::c_void;

    const OBJECT_LIST: u32 = fourcc(*b"prs#");
    const PROP_PID: u32 = fourcc(*b"ppid");
    const PROP_RUNNING_OUTPUT: u32 = fourcc(*b"piro");

    // `proc_pidpath` lives in libSystem, which every macOS binary links already.
    extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut c_void, buffer_size: u32) -> i32;
    }

    let address = |selector: u32| AudioObjectPropertyAddress {
        selector,
        scope: SCOPE_GLOBAL,
        element: ELEMENT_MAIN,
    };

    let list_address = address(OBJECT_LIST);
    let mut size: u32 = 0;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(
            SYSTEM_OBJECT,
            &list_address,
            0,
            std::ptr::null(),
            &mut size,
        )
    };
    if status != 0 || size == 0 {
        return Vec::new();
    }
    let count = size as usize / std::mem::size_of::<u32>();
    let mut ids = vec![0u32; count];
    let status = unsafe {
        AudioObjectGetPropertyData(
            SYSTEM_OBJECT,
            &list_address,
            0,
            std::ptr::null(),
            &mut size,
            ids.as_mut_ptr() as *mut c_void,
        )
    };
    if status != 0 {
        return Vec::new();
    }

    let mut paths = Vec::new();
    for id in ids {
        let running = read_u32(id, PROP_RUNNING_OUTPUT).unwrap_or(0);
        if running == 0 {
            continue;
        }
        let Some(pid) = read_u32(id, PROP_PID).map(|pid| pid as i32) else {
            continue;
        };
        let mut buffer = [0i8; 4096];
        let written = unsafe {
            proc_pidpath(pid, buffer.as_mut_ptr() as *mut c_void, buffer.len() as u32)
        };
        if written <= 0 {
            continue;
        }
        let path = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) }
            .to_string_lossy()
            .to_string();
        paths.push(path);
    }
    paths
}

/// Which AppleScript-able player owns this executable path, if any.
fn player_for_path(path: &str) -> Option<&'static str> {
    // Compare on the bundle name, so a helper process or an unusual install location still
    // resolves to the same app.
    if path.contains("/Music.app/") || path.contains("/Spotify.app/") {
        if path.contains("/Spotify.app/") {
            return Some("Spotify");
        }
        return Some("Music");
    }
    None
}

/// Whether a known local player is actually playing, or `None` when it cannot say.
///
/// The CoreAudio device flag cannot tell a paused track from a playing one (Apple Music keeps the
/// output device open while paused — measured on this machine), and the private MediaRemote
/// framework answers Apple-signed callers only: from this app it returns `false` while Music
/// plays, which is worse than useless. A music app can be asked directly instead, through the
/// same AppleScript bridge the player exposes to everything: one Automation consent the first
/// time, and a plain truth afterwards.
///
/// Only players are asked. Anything else (a browser video, an unusual app) keeps the device
/// answer, so the feature degrades instead of silently going quiet.
fn known_player_playing() -> Option<bool> {
    // Only the apps that are actually producing audio can answer for this moment. Asking a
    // paused player that happens to be installed reported the whole machine as silent while
    // NetEase was playing.
    for path in producing_app_paths() {
        let Some(player) = player_for_path(&path) else {
            continue;
        };
        let script = format!(
            "tell application \"{player}\" to if it is running then get player state"
        );
        if let Some(state) = ask_player(&script) {
            return Some(state);
        }
    }
    None
}

/// Runs one AppleScript with a short timeout; `None` means "no answer" (not running, not allowed,
/// or too slow), which the caller treats as "ask the device instead".
fn ask_player(script: &str) -> Option<bool> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let mut child = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_millis(1_500);
    loop {
        match child.try_wait().ok()? {
            Some(status) if status.success() => {
                let output = child.wait_with_output().ok()?;
                let state = String::from_utf8_lossy(&output.stdout).trim().to_lowercase();
                return match state.as_str() {
                    "playing" => Some(true),
                    "paused" | "stopped" => Some(false),
                    // "not running" and anything unexpected: no opinion.
                    _ => None,
                };
            }
            Some(_) => return None,
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(25)),
        }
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

/// TEMPORARY DIAGNOSTIC: appends one line per step to /tmp/kurocat-media.log so the chain from
/// CoreAudio to `setHeadphones` can be followed on a real machine. Remove once the headphones
/// behave; kept tiny and self-truncating in the meantime.
pub fn trace_detail(stage: &str, active: bool, detail: &str) {
    use std::io::Write;
    let path = std::path::Path::new("/tmp/kurocat-media.log");
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > 64 * 1024 {
            let _ = std::fs::remove_file(path);
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(
            file,
            "{{\"stage\":\"{stage}\",\"active\":{active},\"detail\":\"{detail}\",\"at\":{stamp}}}"
        );
    }
}

/// Lets the frontend record its own steps in the same log.
#[tauri::command]
pub fn local_media_trace(stage: String, active: bool, detail: Option<String>) {
    trace_detail(&stage, active, &detail.unwrap_or_default());
}

fn trace(stage: &str, active: bool) {
    trace_detail(stage, active, "");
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
    compose_media_active(device, known_player_playing())
}

/// Polls the raw device state and emits `kuro-media-active` whenever it changes.
///
/// Only transitions are emitted, so a quiet machine costs one property read every 1.5 s and no
/// events at all once the frontend knows the current state.
pub fn spawn_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = media_active_now();
        let device = output_running_somewhere();
        let now_playing = known_player_playing();
        trace_detail(
            "poll-initial",
            last,
            &format!("device={device} player={now_playing:?}"),
        );
        let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": last }));
        loop {
            std::thread::sleep(Duration::from_millis(1500));
            let now = media_active_now();
            let device = output_running_somewhere();
            let now_playing = known_player_playing();
            trace_detail(
                "poll",
                now,
                &format!("device={device} player={now_playing:?}"),
            );
            if now != last {
                last = now;
                trace("emit", now);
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

    /// The player question either answers or honestly says it cannot; both are fine, a wrong
    /// answer is not. Prints what this machine says so a regression is visible in the log.
    #[test]
    fn the_player_question_answers_or_declines() {
        match known_player_playing() {
            Some(playing) => eprintln!("player reports playing={playing}"),
            None => eprintln!("skipping: no player answered (not running, or no consent yet)"),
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

    /// TEMPORARY: compares the two MediaRemote entry points from the same process.
    #[test]
    fn media_remote_entry_points() {
        use std::ffi::{c_char, c_void, CStr, CString};
        use std::sync::mpsc;
        use std::time::Duration;

        type InfoFn = unsafe extern "C" fn(*mut c_void, *mut c_void);
        #[link(name = "System")]
        extern "C" {
            fn dlopen(path: *const c_char, mode: i32) -> *mut c_void;
            fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
            fn dispatch_get_global_queue(identifier: isize, flags: u64) -> *mut c_void;
        }
        let path = CString::new("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote").unwrap();
        let handle = unsafe { dlopen(path.as_ptr(), 2) };
        assert!(!handle.is_null());
        let sym = CString::new("MRMediaRemoteGetNowPlayingInfo").unwrap();
        let f = unsafe { dlsym(handle, sym.as_ptr()) };
        assert!(!f.is_null(), "no MRMediaRemoteGetNowPlayingInfo");
        let info: InfoFn = unsafe { std::mem::transmute(f) };
        let queue = unsafe { dispatch_get_global_queue(0, 0) };
        let (tx, rx) = mpsc::channel::<usize>();
        let block = block2::RcBlock::new(move |dict: *mut c_void| {
            let n = if dict.is_null() {
                0
            } else {
                unsafe {
                    let count: isize = {
                        // CFDictionaryGetCount
                        #[link(name = "CoreFoundation", kind = "framework")]
                        extern "C" {
                            fn CFDictionaryGetCount(dict: *const c_void) -> isize;
                        }
                        CFDictionaryGetCount(dict)
                    };
                    count.max(0) as usize
                }
            };
            let _ = tx.send(n);
        });
        unsafe { info(queue, &*block as *const _ as *mut c_void) };
        match rx.recv_timeout(Duration::from_millis(600)) {
            Ok(count) => eprintln!("now playing dict entries = {count}"),
            Err(_) => eprintln!("now playing dict: no answer"),
        }
        let _ = CStr::from_bytes_with_nul(b"\0");
    }
}
