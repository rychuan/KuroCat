//! LOCAL FORK — jump back to an Orca session from a bubble click (with clipboard fallback).

#[cfg(target_os = "macos")]
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const JUMP_TIMEOUT_MS: u64 = 900;
const CLIPBOARD_WAIT: Duration = Duration::from_millis(1_000);
const SESSION_KEY_MAX_CHARS: usize = 200;
const CLIPBOARD_MAX_CHARS: usize = 600;

pub(crate) fn clean_session_key(session_key: &str) -> Option<String> {
    let key = session_key.trim();
    if key.is_empty() || key.chars().count() > SESSION_KEY_MAX_CHARS { return None; }
    key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.' | '/')).then(|| key.to_string())
}

fn is_jumpable_key(key: &str) -> bool {
    key.starts_with("term_") || key.starts_with("structured-agent-session") || key.starts_with("structworker_")
}

#[allow(dead_code)]
pub(crate) fn is_jumpable_session(session_key: &str) -> bool {
    clean_session_key(session_key).is_some_and(|k| is_jumpable_key(&k))
}

pub(crate) fn clipboard_text(tip: &str, session_key: &str) -> Option<String> {
    let key = clean_session_key(session_key)?;
    let mut text = tip.lines().map(str::trim).filter(|l| !l.is_empty()).take(8).collect::<Vec<_>>().join("\n");
    if !text.is_empty() { text.push('\n'); }
    text.push_str(&key);
    Some(text.chars().take(CLIPBOARD_MAX_CHARS).collect())
}

fn wait_with_deadline(child: &mut Child, timeout: Duration) -> Option<bool> {
    match crate::local::process::wait_with_deadline(child, timeout) {
        crate::local::process::WaitOutcome::Exited(s) => Some(s.success()),
        crate::local::process::WaitOutcome::TimedOut => None,
        crate::local::process::WaitOutcome::Cancelled | crate::local::process::WaitOutcome::HandleError => Some(false),
    }
}

fn run_orca(args: &[&str]) -> bool {
    let deadline = Instant::now() + Duration::from_millis(JUMP_TIMEOUT_MS);
    for &program in crate::local::orca_bridge::orca_cli_candidates() {
        let Ok(mut child) = Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
            continue;
        };
        return wait_with_deadline(&mut child, deadline.saturating_duration_since(Instant::now())).unwrap_or(false);
    }
    false
}

fn finish_copy(child: &mut Child, wrote: bool) -> bool {
    wait_with_deadline(child, CLIPBOARD_WAIT).unwrap_or(false) && wrote
}

#[cfg(target_os = "macos")]
fn copy_to_clipboard(text: &str) -> bool {
    let Ok(mut child) = Command::new("pbcopy").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else { return false; };
    let wrote = child.stdin.take().is_some_and(|mut s| s.write_all(text.as_bytes()).is_ok());
    finish_copy(&mut child, wrote)
}

#[cfg(not(target_os = "macos"))]
fn copy_to_clipboard(_text: &str) -> bool { false }

#[tauri::command]
pub async fn local_orca_jump(session_key: String, tip: String) -> String {
    tauri::async_runtime::spawn_blocking(move || jump_blocking(session_key, tip))
        .await
        .unwrap_or_else(|_| "failed".to_string())
}

fn jump_blocking(session_key: String, tip: String) -> String {
    let Some(key) = clean_session_key(&session_key).filter(|k| is_jumpable_key(k)) else { return "none".into(); };
    if run_orca(&["terminal", "switch", "--terminal", key.as_str()]) { return "jumped".into(); }
    match clipboard_text(&tip, &key) {
        Some(text) if copy_to_clipboard(&text) => "copied".into(),
        _ => "failed".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_sh(cmd: &str) -> Child { Command::new("/bin/sh").args(["-c", cmd]).spawn().unwrap() }
    fn spawn_sleep(sec: &str) -> Child { Command::new("/bin/sleep").arg(sec).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap() }

    #[test]
    fn jump_session_validation_clipboard_and_deadlines() {
        for ok in ["term_0b040c89-46c3-47c3-ae09-2934e2d43a7d", "  structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499  ", "structworker_1234"] {
            assert!(is_jumpable_session(ok), "{ok}");
        }
        let too_long = "t".repeat(SESSION_KEY_MAX_CHARS + 1);
        for bad in ["claude", "", "term_abc; rm -rf /", too_long.as_str()] { assert!(!is_jumpable_session(bad), "{bad}"); }

        assert_eq!(clipboard_text("sockeye · Bash 中… · 2m", "term_abc123").as_deref(), Some("sockeye · Bash 中… · 2m\nterm_abc123"));
        assert_eq!(clipboard_text("   ", "term_abc123").as_deref(), Some("term_abc123"));
        assert_eq!(clipboard_text("x", "   "), None);
        assert!(clipboard_text(&"字".repeat(2_000), "term_abc123").unwrap().chars().count() <= CLIPBOARD_MAX_CHARS);

        let mut stuck_copy = Command::new("/bin/sleep").arg("30").stdin(Stdio::piped()).spawn().unwrap();
        let t0 = Instant::now();
        assert!(!finish_copy(&mut stuck_copy, true) && t0.elapsed() < Duration::from_secs(4));

        let mut stuck = spawn_sleep("5");
        let t1 = Instant::now();
        assert_eq!(wait_with_deadline(&mut stuck, Duration::from_millis(120)), None);
        assert!(t1.elapsed() < Duration::from_secs(2) && stuck.try_wait().unwrap().is_some());

        assert_eq!(wait_with_deadline(&mut spawn_sh("exit 0"), Duration::from_millis(900)), Some(true));
        assert_eq!(wait_with_deadline(&mut spawn_sh("exit 3"), Duration::from_millis(900)), Some(false));
    }

    fn code_without_comments(source: &str) -> String {
        let bytes = source.as_bytes();
        let mut out = String::with_capacity(source.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
                while i < bytes.len() && bytes[i] != b'\n' { i += 1; }
            } else if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') { i += 1; }
                i = (i + 2).min(bytes.len());
            } else {
                out.push(bytes[i] as char);
                i += 1;
            }
        }
        out
    }

    #[test]
    fn local_orca_jump_is_async_and_runs_on_the_blocking_pool() {
        let source = code_without_comments(include_str!("orca_jump.rs"));
        let needle = ["fn local_orca_", "jump"].concat();
        let start = source.find(&needle).expect("local_orca_jump is gone");
        let open = start + source[start..].find('{').unwrap();
        let signature = source[..open].split_whitespace().collect::<Vec<_>>().join(" ");
        let fn_at = signature.rfind("fn local_orca_jump").unwrap();
        assert!(signature[..fn_at].ends_with("pub async "));
        let body = &source[open..];
        let body = &body[..body.find("\n}").unwrap()];
        assert!(body.lines().any(|line| line.trim_start().starts_with("tauri::async_runtime::spawn_blocking(")));
    }
}
