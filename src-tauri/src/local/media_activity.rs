//! LOCAL FORK — macOS CoreAudio playback detector (device half AND whitelisted player half).
#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const MEDIA_EVENT: &str = "kuro-media-active";
const OBS_MEDIA_EVENT: &str = "mediaActive";
const SYSTEM_OBJECT: u32 = 1;
const fn fourcc(bytes: [u8; 4]) -> u32 { u32::from_be_bytes(bytes) }
const SCOPE_GLOBAL: u32 = fourcc(*b"glob");
const SCOPE_OUTPUT: u32 = fourcc(*b"outp");
const ELEMENT_MAIN: u32 = 0;
const ELEMENT_MAIN_CHANNEL: u32 = 1;
const PROP_DEFAULT_OUTPUT_DEVICE: u32 = fourcc(*b"dOut");
const PROP_DEFAULT_SYSTEM_OUTPUT_DEVICE: u32 = fourcc(*b"sOut");
const PROP_DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(*b"gone");
const PROP_MUTE: u32 = fourcc(*b"mute");
const PROP_VOLUME_SCALAR: u32 = fourcc(*b"volm");
const MEDIA_TRACE_PATH: &str = "/tmp/kurocat-media.log";

const PLAYER_PATHS: [&str; 17] = [
    "/Music.app/", "/Spotify.app/", "/NeteaseMusic.app/", "/QQMusic.app/", "/KugouMusic.app/",
    "/VLC.app/", "/IINA.app/", "/Safari.app/", "/Google Chrome.app/", "/Arc.app/",
    "/Firefox.app/", "/Microsoft Edge.app/", "/Podcasts.app/", "/TV.app/",
    "/QuickTime Player.app/", "/Brave Browser.app/", "/YesPlayMusic.app/",
];

#[repr(C)]
struct AudioObjectPropertyAddress { selector: u32, scope: u32, element: u32 }

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(object_id: u32, address: *const AudioObjectPropertyAddress, qualifier_size: u32, qualifier: *const c_void, data_size: *mut u32) -> i32;
    fn AudioObjectGetPropertyData(object_id: u32, address: *const AudioObjectPropertyAddress, qualifier_size: u32, qualifier: *const c_void, data_size: *mut u32, out_data: *mut c_void) -> i32;
}

fn read_prop<T>(object_id: u32, selector: u32, scope: u32, element: u32) -> Option<T> {
    let address = AudioObjectPropertyAddress { selector, scope, element };
    let mut value: T = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of::<T>() as u32;
    let status = unsafe { AudioObjectGetPropertyData(object_id, &address, 0, std::ptr::null(), &mut size, &mut value as *mut T as *mut c_void) };
    (status == 0 && size as usize == std::mem::size_of::<T>()).then_some(value)
}

fn read_u32(object_id: u32, selector: u32) -> Option<u32> {
    read_prop::<u32>(object_id, selector, SCOPE_GLOBAL, ELEMENT_MAIN)
}

fn default_device(selector: u32) -> Option<u32> {
    read_u32(SYSTEM_OBJECT, selector).filter(|id| *id != 0)
}

fn device_running(device: Option<u32>) -> bool {
    device.and_then(|id| read_u32(id, PROP_DEVICE_IS_RUNNING_SOMEWHERE)).unwrap_or(0) != 0
}

fn is_silenced(mute: Option<u32>, volume: Option<f32>) -> Option<bool> {
    match (mute, volume) {
        (None, None) => None,
        (m, v) => Some(m == Some(1) || v.is_some_and(|x| x <= 0.0)),
    }
}

fn output_silenced(device: Option<u32>) -> Option<bool> {
    let id = device?;
    is_silenced(
        read_prop::<u32>(id, PROP_MUTE, SCOPE_OUTPUT, ELEMENT_MAIN_CHANNEL),
        read_prop::<f32>(id, PROP_VOLUME_SCALAR, SCOPE_OUTPUT, ELEMENT_MAIN_CHANNEL),
    )
}

fn compose_device_half(dout: (bool, Option<bool>), dsys: (bool, Option<bool>)) -> bool {
    let (mut any_running, mut any_controlled, mut any_audible) = (false, false, false);
    for (running, silenced) in [dout, dsys] {
        if !running { continue; }
        any_running = true;
        if let Some(s) = silenced { any_controlled = true; any_audible |= !s; }
    }
    if any_controlled { any_audible } else { any_running }
}

fn output_running_pair() -> [(bool, Option<bool>); 2] {
    [default_device(PROP_DEFAULT_OUTPUT_DEVICE), default_device(PROP_DEFAULT_SYSTEM_OUTPUT_DEVICE)]
        .map(|d| (device_running(d), output_silenced(d)))
}

pub fn output_running_somewhere() -> bool {
    let [dout, dsys] = output_running_pair();
    compose_device_half(dout, dsys)
}

fn process_list_slice(listed: usize, capacity: usize) -> (usize, u32) {
    let count = listed.min(capacity);
    (count, (count * std::mem::size_of::<u32>()) as u32)
}

fn any_producing_app(mut matches: impl FnMut(&str) -> bool) -> bool {
    extern "C" { fn proc_pidpath(pid: i32, buffer: *mut c_void, buffer_size: u32) -> i32; }
    let list_address = AudioObjectPropertyAddress { selector: fourcc(*b"prs#"), scope: SCOPE_GLOBAL, element: ELEMENT_MAIN };
    let mut size: u32 = 0;
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &list_address, 0, std::ptr::null(), &mut size) } != 0 || size == 0 {
        return false;
    }
    let mut ids = [0u32; 512];
    let (count, mut size) = process_list_slice(size as usize / std::mem::size_of::<u32>(), ids.len());
    if unsafe { AudioObjectGetPropertyData(SYSTEM_OBJECT, &list_address, 0, std::ptr::null(), &mut size, ids.as_mut_ptr() as *mut c_void) } != 0 {
        return false;
    }
    let mut buffer = [0i8; 4096];
    for &id in &ids[..count] {
        if read_u32(id, fourcc(*b"piro")).unwrap_or(0) == 0 { continue; }
        let Some(pid) = read_u32(id, fourcc(*b"ppid")).map(|p| p as i32) else { continue };
        if unsafe { proc_pidpath(pid, buffer.as_mut_ptr() as *mut c_void, buffer.len() as u32) } <= 0 { continue; }
        let path = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) }.to_bytes();
        if std::str::from_utf8(path).map(&mut matches).unwrap_or(false) { return true; }
    }
    false
}

pub(crate) fn is_player_path(path: &str) -> bool {
    PLAYER_PATHS.iter().any(|m| path.contains(m)) || path.rsplit('/').next() == Some("mpv")
}

pub(crate) fn compose_media_active(device_running: bool, player_producing: bool) -> bool {
    device_running && player_producing
}

fn trace_enabled_with(lookup: impl Fn(&str) -> Option<String>) -> bool {
    lookup("KUROCAT_MEDIA_TRACE").is_some_and(|v| {
        let s = v.trim().to_ascii_lowercase();
        !s.is_empty() && s != "0" && s != "false"
    })
}

fn trace_detail_gated(enabled: bool, path: &Path, stage: &str, active: bool, detail: &str) -> bool {
    if !enabled { return false; }
    use std::io::Write;
    if std::fs::metadata(path).is_ok_and(|m| m.len() > 64 * 1024) { let _ = std::fs::remove_file(path); }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    std::fs::OpenOptions::new().create(true).append(true).open(path)
        .and_then(|mut f| writeln!(f, "{{\"stage\":\"{stage}\",\"active\":{active},\"detail\":\"{detail}\",\"at\":{stamp}}}"))
        .is_ok()
}

pub fn trace_detail(stage: &str, active: bool, detail: &str) {
    trace_detail_gated(trace_enabled_with(|n| std::env::var(n).ok()), Path::new(MEDIA_TRACE_PATH), stage, active, detail);
}

#[tauri::command]
pub fn local_media_active() -> bool { media_active_now() }

struct Signals { dout: (bool, Option<bool>), dsys: (bool, Option<bool>), player: bool }
impl Signals {
    fn device(&self) -> bool { compose_device_half(self.dout, self.dsys) }
    fn active(&self) -> bool { compose_media_active(self.device(), self.player) }
    fn detail(&self) -> String { format!("device={} player={} dout={:?} dsys={:?}", self.device(), self.player, self.dout, self.dsys) }
}

fn read_signals() -> Signals {
    let [dout, dsys] = output_running_pair();
    let player = compose_device_half(dout, dsys) && any_producing_app(is_player_path);
    Signals { dout, dsys, player }
}

pub fn media_active_now() -> bool { read_signals().active() }
fn should_poll(paused: bool, headphone_mode: &str) -> bool { !paused && headphone_mode == "auto" }

fn headphone_mode(app: &AppHandle) -> Option<String> {
    Some(app.try_state::<crate::AppState>()?.settings.lock().ok()?.headphone_mode.clone())
}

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
            if !(obs_just_joined || should_poll(paused.load(Ordering::Relaxed), headphone_mode(&app).as_deref().unwrap_or("off"))) {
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

    #[test]
    fn reads_both_default_output_paths() {
        let _ = default_device(PROP_DEFAULT_OUTPUT_DEVICE);
        let _ = default_device(PROP_DEFAULT_SYSTEM_OUTPUT_DEVICE);
        assert!(!device_running(None));
        let _ = output_running_pair();
        let _ = output_running_somewhere();
        assert_eq!(output_silenced(None), None);
    }

    #[test]
    fn device_silence_and_composition_rules() {
        for (a, b, want) in [
            ((true, None), (true, None), true), ((true, None), (false, None), true),
            ((false, None), (true, None), true), ((false, None), (false, None), false),
            ((true, None), (true, Some(true)), false), ((true, None), (true, Some(false)), true),
            ((true, None), (false, None), true), ((false, None), (true, Some(true)), false),
        ] { assert_eq!(compose_device_half(a, b), want, "{a:?} {b:?}"); }
        for (m, v, want) in [
            (None, None, None), (Some(1), None, Some(true)), (Some(0), None, Some(false)),
            (None, Some(0.0), Some(true)), (None, Some(0.37), Some(false)),
            (Some(0), Some(0.0), Some(true)), (Some(1), Some(0.8), Some(true)),
        ] { assert_eq!(is_silenced(m, v), want, "{m:?} {v:?}"); }
        assert!(Signals { dout: (false, None), dsys: (true, None), player: true }.active());
        let call = Signals { dout: (false, None), dsys: (true, None), player: false };
        assert!(call.device() && !call.active());
        assert_eq!((compose_media_active(true, true), compose_media_active(true, false), compose_media_active(false, true), compose_media_active(false, false)), (true, false, false, false));
        assert!(should_poll(false, "auto"));
        for (p, mode) in [(true, "auto"), (false, "off"), (false, "on"), (true, "off")] { assert!(!should_poll(p, mode)); }
        assert_eq!((process_list_slice(520, 512), process_list_slice(300, 512), process_list_slice(0, 512)), ((512, 2048), (300, 1200), (0, 0)));
    }

    #[test]
    fn media_trace_gating_and_truncation() {
        for v in [None, Some(""), Some("   "), Some("0"), Some("FALSE")] {
            assert!(!trace_enabled_with(|_| v.map(str::to_string)), "{v:?}");
        }
        for v in ["1", "yes"] { assert!(trace_enabled_with(|_| Some(v.into())), "{v}"); }
        assert!(!trace_enabled_with(|n| (n != "KUROCAT_MEDIA_TRACE").then(|| "1".into())));

        let dir = std::env::temp_dir().join(format!("kurocat-media-trace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("kurocat-media.log");
        assert!(!trace_detail_gated(false, &path, "emit", true, "BlackHole") && !path.exists());
        assert!(trace_detail_gated(true, &path, "emit", true, "device=true player=false"));
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("\"stage\":\"emit\"") && body.contains("\"active\":true") && body.contains("device=true player=false"), "{body}");
        std::fs::write(&path, vec![b'x'; 64 * 1024 + 1]).unwrap();
        assert!(trace_detail_gated(true, &path, "emit", false, "y") && std::fs::metadata(&path).unwrap().len() < 1024);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn player_whitelist_matches_expected_paths() {
        for p in [
            "/System/Applications/Music.app/Contents/MacOS/Music",
            "/Applications/NeteaseMusic.app/Contents/MacOS/NeteaseMusic",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/System/Applications/Podcasts.app/Contents/MacOS/Podcasts",
            "/System/Applications/TV.app/Contents/MacOS/TV",
            "/Applications/QuickTime Player.app/Contents/MacOS/QuickTime Player",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/YesPlayMusic.app/Contents/MacOS/YesPlayMusic",
            "/Applications/mpv.app/Contents/MacOS/mpv",
            "/opt/homebrew/bin/mpv",
        ] { assert!(is_player_path(p), "{p}"); }
        for p in [
            "/Applications/FineTune.app/Contents/MacOS/FineTune",
            "/Applications/Lark.app/Contents/MacOS/Lark Helper",
            "/usr/sbin/coreaudiod",
            "/usr/bin/mpvbogus-helper",
        ] { assert!(!is_player_path(p), "{p}"); }
    }

    #[test]
    fn playing_audio_is_visible_in_the_property() {
        if std::env::var("KUROCAT_AUDIO_E2E").as_deref() != Ok("1") || output_running_somewhere() { return; }
        let Ok(mut child) = std::process::Command::new("/usr/bin/afplay").arg("/System/Library/Sounds/Glass.aiff").spawn() else { return };
        let seen = (0..12).any(|_| { std::thread::sleep(Duration::from_millis(120)); output_running_somewhere() });
        let _ = child.kill();
        let _ = child.wait();
        assert!(seen, "playing audio never showed up in either default output device property");
    }
}
