//! LOCAL FORK CUSTOMIZATIONS — this file is OURS, not upstream's.
//!
//! "Is anything actually playing through the speakers or headphones right now?" — asked of
//! CoreAudio every 1.5 s, so the cat can put its gaming headphones on while music or a video
//! plays instead of only while a game is detected (upstream's `auto` means game/gamepad).
//!
//! Two halves, and both must be true.
//!
//! **Device half** — `kAudioDevicePropertyDeviceIsRunningSomewhere` (`gone`, "does any process hold
//! this device open and running IO") read on the *union* of the two default output paths:
//! `kAudioHardwarePropertyDefaultOutputDevice` (`dOut`) and
//! `kAudioHardwarePropertyDefaultSystemOutputDevice` (`sOut`). Either one running IO counts as
//! "the machine could be heard right now". `dOut` alone is not enough, and that is not theory: on
//! this machine `dOut` is a virtual device (BlackHole 2ch) while `sOut` is a pair of Bluetooth buds,
//! so whichever one the player happens to be filling, the other's flag says nothing. A caller that
//! only watches `dOut` reads the wrong device on any machine where those two have been pointed
//! apart. The property needs no permission at all (unlike screen or audio capture), costs one
//! property read, and has existed since 10.5.
//!
//! **Player half** — `kAudioProcessPropertyIsRunningOutput` (`piro`) of every HAL process object
//! (`kAudioHardwarePropertyProcessObjectList`), each resolved to a path with `proc_pidpath` and
//! matched against `PLAYER_PATHS`. The device flag alone is not enough: Apple Music keeps the
//! output device open while it is *paused* (measured here: `runningSomewhere=1` with Music paused),
//! and Lark's call helper plus FineTune hold it open permanently, so the device flag is often 1 for
//! reasons that have nothing to do with music. A player's own per-process flag does flip on pause.
//!
//! Composed: no device activity means silence; device activity plus no whitelisted player producing
//! means silence too — that second half is what makes "pause, and the cat takes the headphones off"
//! work, so it is not negotiable.
//!
//! MediaRemote is retired. `MRMediaRemoteGetNowPlayingApplicationIsPlaying` was the first candidate
//! for the player half, reached through `dlopen`; on a real machine the private framework only
//! answers Apple-signed callers, so it returned nothing we could use. That path was verified to be
//! a dead end — do not walk it again; the per-process HAL API above replaced it.
//!
//! The debounce (2 s before wearing, 6 s of silence before taking them off) lives in
//! `src/local/media.ts`, not here: this module only reports the raw transition, and the frontend
//! decides. Kept apart so the timing rules stay unit-testable without audio.

#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

/// Event the frontend listens to; the payload is `{ "active": bool }`.
pub const MEDIA_EVENT: &str = "kuro-media-active";
/// Event the OBS browser source listens to (`obs.rs` relays it over SSE); the payload is `true` or
/// `false`, so the streamed cat wears the headphones on the same rule as the desktop one.
const OBS_MEDIA_EVENT: &str = "mediaActive";

const SYSTEM_OBJECT: u32 = 1;

const fn fourcc(bytes: [u8; 4]) -> u32 {
    u32::from_be_bytes(bytes)
}

const SCOPE_GLOBAL: u32 = fourcc(*b"glob");
const ELEMENT_MAIN: u32 = 0;
const PROP_DEFAULT_OUTPUT_DEVICE: u32 = fourcc(*b"dOut");
/// `kAudioHardwarePropertyDefaultSystemOutputDevice` — fourcc `sOut` (the Apple header is the
/// authority here; there is no `dSys` property, and a wrong selector fails with `who?` instead of
/// returning a device, which would silently make the union collapse back to `dOut` alone).
const PROP_DEFAULT_SYSTEM_OUTPUT_DEVICE: u32 = fourcc(*b"sOut");
const PROP_DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(*b"gone");
/// `kAudioDevicePropertyMute` and `kAudioDevicePropertyVolumeScalar` live on the output scope of
/// the first channel, not on the device as a whole.
const SCOPE_OUTPUT: u32 = fourcc(*b"outp");
const ELEMENT_MAIN_CHANNEL: u32 = 1;
const PROP_MUTE: u32 = fourcc(*b"mute");
const PROP_VOLUME_SCALAR: u32 = fourcc(*b"volm");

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

fn read_prop<T>(object_id: u32, selector: u32, scope: u32, element: u32) -> Option<T> {
    let address = AudioObjectPropertyAddress {
        selector,
        scope,
        element,
    };
    let mut value: T = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of::<T>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            object_id,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            &mut value as *mut T as *mut c_void,
        )
    };
    if status == 0 && size as usize == std::mem::size_of::<T>() {
        Some(value)
    } else {
        None
    }
}

fn read_u32(object_id: u32, selector: u32) -> Option<u32> {
    read_prop::<u32>(object_id, selector, SCOPE_GLOBAL, ELEMENT_MAIN)
}

/// The output device macOS would use right now (re-read every poll: AirPods connecting or a
/// monitor waking up must not leave us watching the previous device).
fn default_output_device() -> Option<u32> {
    read_u32(SYSTEM_OBJECT, PROP_DEFAULT_OUTPUT_DEVICE).filter(|id| *id != 0)
}

/// The device macOS routes system alert sounds to. Usually the same object as
/// `default_output_device()`; different on a machine where those two have been pointed apart (a
/// virtual output for recording next to real Bluetooth buds), which is exactly the case where
/// `dOut` alone answers the wrong question.
fn default_system_output_device() -> Option<u32> {
    read_u32(SYSTEM_OBJECT, PROP_DEFAULT_SYSTEM_OUTPUT_DEVICE).filter(|id| *id != 0)
}

/// Whether a device id is running IO for at least one process. Unknown id or a failed property
/// read means "not running", so a virtual device that omits the property cannot break the pet.
fn device_running(device: Option<u32>) -> bool {
    device
        .and_then(|id| read_u32(id, PROP_DEVICE_IS_RUNNING_SOMEWHERE))
        .unwrap_or(0)
        != 0
}

/// Whether a device's main output channel is muted or turned all the way down.
///
/// `None` means the device exposes neither control (a virtual or aggregate device often does
/// not), which is not the same as "not silenced": see `compose_device_half`.
fn is_silenced(mute: Option<u32>, volume: Option<f32>) -> Option<bool> {
    match (mute, volume) {
        (None, None) => None,
        (mute, volume) => Some(mute == Some(1) || volume.is_some_and(|v| v <= 0.0)),
    }
}

fn output_silenced(device: Option<u32>) -> Option<bool> {
    let id = device?;
    let mute = read_prop::<u32>(id, PROP_MUTE, SCOPE_OUTPUT, ELEMENT_MAIN_CHANNEL);
    let volume = read_prop::<f32>(id, PROP_VOLUME_SCALAR, SCOPE_OUTPUT, ELEMENT_MAIN_CHANNEL);
    is_silenced(mute, volume)
}

/// The device half: "the machine could be heard right now".
///
/// Split out as a pure function precisely because the two FFI reads are what made the old test
/// depend on the machine's audio routing: this way the union itself is unit-tested without audio.
/// `dout` is the default output device, `dsys` the default *system* output device (`sOut`), each as
/// `(running IO, silenced)`: a player may reach the speakers through either one, so either running
/// means something is being heard. On this machine they are different devices — `dOut` is BlackHole
/// 2ch, `sOut` is a pair of Bluetooth buds — which is exactly the case a single device read gets
/// wrong, and also why silence is decided by whichever running device has a volume or mute control:
/// muting the buds must count even though the virtual `dOut` beside them has no controls at all.
fn compose_device_half(dout: (bool, Option<bool>), dsys: (bool, Option<bool>)) -> bool {
    let mut any_running = false;
    let mut any_controlled = false;
    let mut any_audible_controlled = false;
    for (running, silenced) in [dout, dsys] {
        if !running {
            continue;
        }
        any_running = true;
        if let Some(silenced) = silenced {
            any_controlled = true;
            any_audible_controlled |= !silenced;
        }
    }
    if any_controlled {
        any_audible_controlled
    } else {
        any_running
    }
}

/// Both default output paths and whether each is running IO right now.
fn output_running_pair() -> [(bool, Option<bool>); 2] {
    [
        (device_running(default_output_device()), output_silenced(default_output_device())),
        (
            device_running(default_system_output_device()),
            output_silenced(default_system_output_device()),
        ),
    ]
}

/// Whether either default output path is running IO for at least one process.
pub fn output_running_somewhere() -> bool {
    let [dout, dsys] = output_running_pair();
    compose_device_half(dout, dsys)
}

/// Whether any application currently producing audio on the default output device satisfies
/// `matches`, which stops at the first one instead of walking the whole process list.
///
/// CoreAudio answers this per process (`kAudioHardwarePropertyProcessObjectList` plus
/// `kAudioProcessPropertyIsRunningOutput`), which is how the module knows *which* player to ask
/// instead of interrogating every app it knows: with Music paused and NetEase playing, asking
/// Music first reported the whole machine as silent.
fn any_producing_app(mut matches: impl FnMut(&str) -> bool) -> bool {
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
        return false;
    }
    let listed = size as usize / std::mem::size_of::<u32>();
    // A stack array, not a Vec: this runs on every poll while audio plays, and no machine runs
    // hundreds of CoreAudio processes. A list longer than the array is read up to its capacity.
    let mut ids = [0u32; 512];
    let (count, mut size) = process_list_slice(listed, ids.len());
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
        return false;
    }

    let mut buffer = [0i8; 4096];
    for id in ids[..count].iter().copied() {
        let running = read_u32(id, PROP_RUNNING_OUTPUT).unwrap_or(0);
        if running == 0 {
            continue;
        }
        let Some(pid) = read_u32(id, PROP_PID).map(|pid| pid as i32) else {
            continue;
        };
        let written = unsafe {
            proc_pidpath(pid, buffer.as_mut_ptr() as *mut c_void, buffer.len() as u32)
        };
        if written <= 0 {
            continue;
        }
        // Matched on the borrowed bytes: a process path needs no owned copy.
        let path = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) }.to_bytes();
        if std::str::from_utf8(path).map(&mut matches).unwrap_or(false) {
            return true;
        }
    }
    false
}

/// Bundle paths whose process flag means "this app is playing something right now".
///
/// The per-process flag is the good signal and the device flag is not: on this machine Lark's
/// helper and FineTune hold the output device open permanently, so `runningSomewhere` is always
/// 1 and pausing a player changes nothing. A player's own `IsRunningOutput` does flip — measured
/// with NetEase paused (its entry disappears) and with Music paused (same) — so the question
/// becomes "is any app from this list producing audio".
///
/// Extend the list rather than adding per-app code: the check is just a path match. A bundle is
/// matched by its `.app` folder; `mpv` is usually a bare binary, so it is matched by file name.
const PLAYER_PATHS: [&str; 17] = [
    "/Music.app/",
    "/Spotify.app/",
    "/NeteaseMusic.app/",
    "/QQMusic.app/",
    "/KugouMusic.app/",
    "/VLC.app/",
    "/IINA.app/",
    "/Safari.app/",
    "/Google Chrome.app/",
    "/Arc.app/",
    "/Firefox.app/",
    "/Microsoft Edge.app/",
    "/Podcasts.app/",
    "/TV.app/",
    "/QuickTime Player.app/",
    "/Brave Browser.app/",
    "/YesPlayMusic.app/",
];

/// How much of the CoreAudio process list to read into a buffer of `capacity` ids: the number of
/// ids, and the byte size to hand the API.
///
/// That byte size is the buffer's size on the way in: the API takes it as the space it may write to,
/// so it must describe the buffer and not the whole list, or a long list runs past the buffer.
fn process_list_slice(listed: usize, capacity: usize) -> (usize, u32) {
    let count = listed.min(capacity);
    (count, (count * std::mem::size_of::<u32>()) as u32)
}

/// Whether this executable path belongs to an app we treat as a media player.
pub(crate) fn is_player_path(path: &str) -> bool {
    PLAYER_PATHS.iter().any(|marker| path.contains(marker)) || path.rsplit('/').next() == Some("mpv")
}

/// Whether any app from the list is producing audio right now.
fn player_producing() -> bool {
    any_producing_app(is_player_path)
}

/// Combines the two signals; split out so the rule is unit-tested without any audio.
pub(crate) fn compose_media_active(device_running: bool, player_producing: bool) -> bool {
    // Both halves matter: the device proves something could be heard (and is the cheap early
    // exit), and a player's own flag proves it is this moment rather than a paused stream or a
    // chat app holding the device open.
    device_running && player_producing
}

/// Where the media trace goes when somebody asks for it: `/tmp`, so a person can `tail -f` it while
/// reproducing a headphone bug, and self-truncating (below) so it cannot grow without bound.
const MEDIA_TRACE_PATH: &str = "/tmp/kurocat-media.log";

/// **Silent unless asked for.** With `KUROCAT_MEDIA_TRACE=1` set, one JSON line per step is appended
/// to `/tmp/kurocat-media.log`, so the chain from CoreAudio to `setHeadphones` can be followed on a
/// real machine while chasing a headphone bug (`KUROCAT_MEDIA_TRACE=1 open -a KuroCat`).
///
/// Off by default, and that is the point: `detail` carries `proc_pidpath` process paths, the file
/// sits world-readable in `/tmp`, and the pet runs all day — a diagnostic nobody asked for is a
/// leak with a timer on it. This used to be an unconditional "TEMPORARY DIAGNOSTIC" on a live path
/// (2026-12-10 audit, F1). With the variable unset, the call returns before it touches the
/// filesystem: no `metadata`, no `open`, no bytes, so the 1500 ms poll keeps its early exit.
pub fn trace_detail(stage: &str, active: bool, detail: &str) {
    trace_detail_gated(
        trace_enabled_with(|name| std::env::var(name).ok()),
        Path::new(MEDIA_TRACE_PATH),
        stage,
        active,
        detail,
    );
}

/// Whether the operator asked for the media trace, given an environment lookup.
///
/// Split from the `std::env` call the way `has_orca_agent_marker` is (`orca_bridge_install.rs`), so a test asserts
/// the rule instead of the process environment. Only a real, positive value counts: an empty
/// assignment (`KUROCAT_MEDIA_TRACE=` left in a shell profile) must not switch a log on.
fn trace_enabled_with(lookup: impl Fn(&str) -> Option<String>) -> bool {
    match lookup("KUROCAT_MEDIA_TRACE") {
        Some(value) => {
            let value = value.trim().to_ascii_lowercase();
            !value.is_empty() && value != "0" && value != "false"
        }
        None => false,
    }
}

/// One line into `path`, starting the file over once it passes 64 KiB. Returns whether it wrote.
///
/// `enabled` is a parameter rather than a second environment read so a test can prove the "off"
/// half too: off has to mean no file is even created.
fn trace_detail_gated(
    enabled: bool,
    path: &Path,
    stage: &str,
    active: bool,
    detail: &str,
) -> bool {
    if !enabled {
        return false;
    }
    use std::io::Write;
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > 64 * 1024 {
            let _ = std::fs::remove_file(path);
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    match std::fs::OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut file) => writeln!(
            file,
            "{{\"stage\":\"{stage}\",\"active\":{active},\"detail\":\"{detail}\",\"at\":{stamp}}}"
        )
        .is_ok(),
        Err(_) => false,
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

/// One poll's raw signals plus the composed answer, so the poller reads each property once.
struct Signals {
    dout: (bool, Option<bool>),
    dsys: (bool, Option<bool>),
    player: bool,
}

impl Signals {
    fn device(&self) -> bool {
        compose_device_half(self.dout, self.dsys)
    }

    fn active(&self) -> bool {
        compose_media_active(self.device(), self.player)
    }

    fn detail(&self) -> String {
        format!(
            "device={} player={} dout={:?} dsys={:?}",
            self.device(),
            self.player,
            self.dout,
            self.dsys
        )
    }
}

/// Reads one poll's worth of signals.
///
/// The device half comes first and gates everything: when neither default output path is running,
/// there is nothing to enumerate, so the common quiet machine costs two property reads per poll and
/// no process walk at all.
fn read_signals() -> Signals {
    let [dout, dsys] = output_running_pair();
    if !compose_device_half(dout, dsys) {
        return Signals {
            dout,
            dsys,
            player: false,
        };
    }
    Signals {
        dout,
        dsys,
        player: player_producing(),
    }
}

/// Whether the person is actually listening to something right now.
pub fn media_active_now() -> bool {
    read_signals().active()
}

/// Whether a poll should read CoreAudio, given the pet's pause flag and headphone mode.
///
/// Only `auto` listens to playback: with headphones `on` or `off` the answer is never consulted, and
/// a paused pet has no headphones to wear. Reading nothing in those states is what keeps an idle
/// pet off the audio hardware entirely.
fn should_poll(paused: bool, headphone_mode: &str) -> bool {
    !paused && headphone_mode == "auto"
}

/// The persisted headphone mode, or `None` when the app state is not managed (unit tests, CLI runs).
fn headphone_mode(app: &AppHandle) -> Option<String> {
    let state = app.try_state::<crate::AppState>()?;
    let settings = state.settings.lock().ok()?;
    Some(settings.headphone_mode.clone())
}

/// Polls the raw device state and emits `kuro-media-active` whenever it changes.
///
/// Only transitions are emitted, and nothing at all is read while the pet is paused or the
/// headphones are not on `auto`. A browser source that just connected missed the earlier
/// transitions, so the first poll after it joins answers it from a fresh read.
pub fn spawn_poller(app: AppHandle, paused: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let initial = read_signals();
        let mut last = initial.active();
        trace_detail("poll-initial", last, &initial.detail());
        let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": last }));
        let mut obs_was_watching = crate::obs::has_clients();
        loop {
            std::thread::sleep(Duration::from_millis(1500));
            let obs_watching = crate::obs::has_clients();
            let obs_just_joined = obs_watching && !obs_was_watching;
            obs_was_watching = obs_watching;
            let poll = obs_just_joined
                || should_poll(
                    paused.load(Ordering::Relaxed),
                    headphone_mode(&app).as_deref().unwrap_or("off"),
                );
            if !poll {
                continue;
            }
            let signals = read_signals();
            let now = signals.active();
            let changed = now != last;
            if changed {
                last = now;
                trace_detail("emit", now, &signals.detail());
                let _ = app.emit(MEDIA_EVENT, serde_json::json!({ "active": now }));
            }
            if obs_just_joined || changed {
                crate::obs::broadcast_raw(OBS_MEDIA_EVENT, if now { "true" } else { "false" });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads the properties once so a broken FFI signature fails the build's test run rather than
    /// showing up as "the cat never wears headphones" weeks later. Only the calls have to return:
    /// their values are whatever the machine is doing right now, so nothing here depends on audio
    /// routing (that used to be the source of a red test), and a machine with no output device at
    /// all legitimately reports none — the poller then reads as silent.
    #[test]
    fn reads_both_default_output_paths() {
        let _ = default_output_device();
        // Virtual and aggregate devices legitimately report no system output device; only a
        // successful read is required, and `device_running(None)` has to answer false.
        let _ = default_system_output_device();
        assert!(!device_running(None));
        let _ = output_running_pair();
        let _ = output_running_somewhere();
        assert_eq!(output_silenced(None), None, "no device: no opinion");
    }

    /// The union semantics of the device half, with no audio and no FFI: `dOut` quiet while the system output
    /// runs counts as playback. This is the case that used to flake — a virtual `dOut` (BlackHole
    /// 2ch) next to real system-output buds (`sOut`), with the sound audible on `sOut` only.
    #[test]
    fn device_half_is_the_union_of_dout_and_dsys() {
        assert!(compose_device_half((true, None), (true, None)), "both running is audible");
        assert!(compose_device_half((true, None), (false, None)), "dOut alone is audible");
        assert!(
            compose_device_half((false, None), (true, None)),
            "the system output alone is audible: a virtual dOut must not hide real playback"
        );
        assert!(!compose_device_half((false, None), (false, None)), "neither running is silence");
    }

    /// Mute and volume live on the main output channel. A device that exposes neither control is
    /// not "not silenced" — it simply has no say.
    #[test]
    fn silence_is_mute_or_zero_volume() {
        assert_eq!(is_silenced(None, None), None, "no controls: no opinion");
        assert_eq!(is_silenced(Some(1), None), Some(true), "muted");
        assert_eq!(is_silenced(Some(0), None), Some(false));
        assert_eq!(is_silenced(None, Some(0.0)), Some(true), "volume all the way down");
        assert_eq!(is_silenced(None, Some(0.37)), Some(false));
        assert_eq!(is_silenced(Some(0), Some(0.0)), Some(true));
        assert_eq!(is_silenced(Some(1), Some(0.8)), Some(true), "mute wins over volume");
    }

    /// The machine this fork is built on: a virtual `dOut` with no controls next to real buds.
    /// Muting the buds is silence even though `dOut` still runs IO; a running device without
    /// controls alone still counts as audible, which is the union rule above.
    #[test]
    fn a_muted_controlled_device_overrides_an_uncontrolled_one() {
        let virtual_dout = (true, None);
        let buds = (true, Some(true));
        assert!(!compose_device_half(virtual_dout, buds), "the buds are muted: nothing is heard");
        assert!(compose_device_half(virtual_dout, (true, Some(false))), "buds audible");
        assert!(compose_device_half(virtual_dout, (false, None)), "only dOut runs: audible");
        assert!(!compose_device_half((false, None), buds), "nothing but muted buds runs");
    }

    /// The composed answer must still require a whitelisted player once the device half is on,
    /// including the system-output-only route through `Signals`.
    #[test]
    fn dsys_only_still_needs_a_player() {
        let music = Signals {
            dout: (false, None),
            dsys: (true, None),
            player: true,
        };
        assert!(music.device());
        assert!(music.active());
        let silent_call = Signals {
            dout: (false, None),
            dsys: (true, None),
            player: false,
        };
        assert!(silent_call.device());
        assert!(
            !silent_call.active(),
            "a chat helper holding the device open is not playback"
        );
    }

    #[test]
    fn playback_needs_both_halves() {
        assert_eq!(compose_media_active(true, true), true);
        // Paused player: the device is still held open by Lark's helper and FineTune on this
        // machine, so the device half is not evidence of anything.
        assert_eq!(compose_media_active(true, false), false);
        assert_eq!(compose_media_active(false, true), false, "no device, no sound");
        assert_eq!(compose_media_active(false, false), false);
    }

    /// The poller only exists for `auto`. Any other headphone mode, or a paused pet, must keep the
    /// thread asleep instead of walking CoreAudio every tick for an answer nobody reads.
    #[test]
    fn only_auto_on_an_unpaused_pet_reads_the_audio_hardware() {
        assert!(should_poll(false, "auto"));
        assert!(!should_poll(true, "auto"), "a paused pet has nothing to wear");
        assert!(!should_poll(false, "off"), "off is also the default mode");
        assert!(!should_poll(false, "on"));
        assert!(!should_poll(true, "off"));
    }

    /// The process list is read into a fixed stack buffer, so the size handed to CoreAudio is
    /// the buffer's, never the list's (found in the audit of local/5.3.1-2).
    #[test]
    fn a_long_process_list_is_read_only_up_to_the_buffer() {
        let (count, size) = process_list_slice(520, 512);
        assert_eq!(count, 512);
        assert_eq!(size, 2048, "the API would write 2080 bytes into a 2048-byte buffer");
        assert_eq!(process_list_slice(300, 512), (300, 1200));
        assert_eq!(process_list_slice(0, 512), (0, 0));
    }

    /// The media trace is a diagnostic, not a feature: absent, empty, `0` or `false` all mean off,
    /// and only a real positive value switches it on. `KUROCAT_MEDIA_TRACE=` left in a shell
    /// profile must not start writing process paths into `/tmp` (2026-12-10 audit, F1).
    #[test]
    fn media_trace_is_off_unless_the_environment_asks_for_it() {
        assert!(!trace_enabled_with(|_| None), "unset is off");
        assert!(!trace_enabled_with(|_| Some(String::new())), "empty is off");
        assert!(!trace_enabled_with(|_| Some("   ".into())), "blank is off");
        assert!(!trace_enabled_with(|_| Some("0".into())), "0 is off");
        assert!(!trace_enabled_with(|_| Some("FALSE".into())), "false is off");
        assert!(trace_enabled_with(|_| Some("1".into())), "1 is on");
        assert!(trace_enabled_with(|_| Some("yes".into())), "any other value is on");
        // Only that one name counts: another variable must not switch the log on.
        assert!(!trace_enabled_with(|name| {
            if name == "KUROCAT_MEDIA_TRACE" {
                None
            } else {
                Some("1".into())
            }
        }));
    }

    /// Off writes nothing at all (not even the file), on writes one line per call, and the file
    /// starts over past 64 KiB instead of growing for as long as the pet runs.
    #[test]
    fn media_trace_writes_only_when_enabled_and_stays_small() {
        let dir = std::env::temp_dir().join(format!("kurocat-media-trace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("kurocat-media.log");

        assert!(
            !trace_detail_gated(false, &path, "emit", true, "BlackHole"),
            "the gate is closed"
        );
        assert!(!path.exists(), "a closed gate must not even create the file");

        assert!(trace_detail_gated(
            true,
            &path,
            "emit",
            true,
            "device=true player=false"
        ));
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("\"stage\":\"emit\""), "{body}");
        assert!(body.contains("\"active\":true"), "{body}");
        assert!(body.contains("device=true player=false"), "{body}");

        // Self-truncation: the 64 KiB ceiling is what keeps a left-on trace from filling /tmp.
        std::fs::write(&path, vec![b'x'; 64 * 1024 + 1]).unwrap();
        assert!(trace_detail_gated(true, &path, "emit", false, "y"));
        let len = std::fs::metadata(&path).unwrap().len();
        assert!(len < 1024, "truncated, not appended to 64 KiB: {len} bytes");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_players_count_as_playback() {
        assert!(is_player_path("/System/Applications/Music.app/Contents/MacOS/Music"));
        assert!(is_player_path(
            "/Applications/NeteaseMusic.app/Contents/MacOS/NeteaseMusic"
        ));
        assert!(is_player_path(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        ));
        // The two processes that hold the device open on the owner's machine and must not count.
        assert!(!is_player_path(
            "/Applications/FineTune.app/Contents/MacOS/FineTune"
        ));
        assert!(!is_player_path(
            "/Applications/Lark.app/Contents/Frameworks/Lark Framework.framework/Versions/1/Helpers/Lark Helper.app/Contents/MacOS/Lark Helper"
        ));
        assert!(!is_player_path("/usr/sbin/coreaudiod"));
    }

    /// The additions of 2026-12-27: Apple's own video and podcast apps, the other common browsers,
    /// and `mpv`, which is usually installed as a bare binary rather than a bundle (matched by its
    /// file name, so a helper whose name merely starts with "mpv" does not count).
    #[test]
    fn the_added_players_are_recognised() {
        for path in [
            "/System/Applications/Podcasts.app/Contents/MacOS/Podcasts",
            "/System/Applications/TV.app/Contents/MacOS/TV",
            "/Applications/QuickTime Player.app/Contents/MacOS/QuickTime Player",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/YesPlayMusic.app/Contents/MacOS/YesPlayMusic",
            "/Applications/mpv.app/Contents/MacOS/mpv",
            "/opt/homebrew/bin/mpv",
        ] {
            assert!(is_player_path(path), "{path} must count as a player");
        }
        // A binary path match must not turn into a match on any path containing the letters.
        assert!(!is_player_path("/Applications/Lark.app/Contents/MacOS/Lark Helper"));
        assert!(!is_player_path("/usr/bin/mpvbogus-helper"));
    }

    /// The end-to-end check: start `afplay`, watch the device half go true, stop it, watch it go
    /// back. Opt-in on purpose — it reads the machine's real audio routing, so running it by
    /// default makes `cargo test` depend on which device `dOut` and `sOut` happen to point at.
    /// Run it deliberately on a machine you can make noise on:
    ///
    /// ```text
    /// KUROCAT_AUDIO_E2E=1 cargo test --lib playing_audio_is_visible_in_the_property -- --nocapture
    /// ```
    #[test]
    fn playing_audio_is_visible_in_the_property() {
        if std::env::var("KUROCAT_AUDIO_E2E").as_deref() != Ok("1") {
            eprintln!("skipping: set KUROCAT_AUDIO_E2E=1 to run the real-audio check");
            return;
        }
        if output_running_somewhere() {
            eprintln!("skipping: audio already running on this machine");
            return;
        }
        let mut child = match std::process::Command::new("/usr/bin/afplay")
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
        assert!(
            seen,
            "playing audio never showed up in either default output device property"
        );
    }
}
