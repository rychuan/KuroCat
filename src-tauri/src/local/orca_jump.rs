//! LOCAL FORK — clicking a pet bubble jumps back to the Orca session it came from.
//!
//! The pet is a HUD: the whole point of reading "Bash 中… · 3m" on the cat is being able to get
//! to the agent behind it. Orca's CLI can raise a terminal tab (`orca terminal switch --terminal
//! term_…`), which is exactly the identity a terminal agent's bubble is keyed by, so that case is
//! a real jump.
//!
//! A chat tab has no CLI switch yet: its bubble is keyed by `structured-agent-session-<uuid>:
//! <uuid>` and Orca only renames chats from the CLI. There the command is a best-effort attempt
//! followed by a clipboard copy of the bubble's own label, so the owner still gets something
//! pasteable instead of a dead click. The frontend shows which of the two happened.
//!
//! The command is async and the CLI wait runs on the async runtime's blocking pool, with a hard
//! deadline: a hung Orca must never freeze the pet's click handler or the Tauri event loop.

#[cfg(target_os = "macos")]
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// How long the CLI gets before we give up and fall back to the clipboard.
///
/// Since 2026-12-10 (audit F3) this is a deadline for the **process**, not just for waiting on it:
/// when it passes, the child is killed and reaped, so a hung `orca` cannot keep a thread alive.
const JUMP_TIMEOUT_MS: u64 = 900;
/// How often the deadline loop looks at the child. Small enough that a fast CLI still feels instant,
/// large enough that a 900 ms budget is not 90 `try_wait` calls.
const JUMP_POLL_STEP_MS: u64 = 10;
/// Longest session key accepted; Orca's own pane keys are well under this.
const SESSION_KEY_MAX_CHARS: usize = 200;
/// Longest clipboard payload; a tooltip is a couple of lines at most.
const CLIPBOARD_MAX_CHARS: usize = 600;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum JumpKind {
    /// `term_<uuid>` — an agent in a terminal pane, which the CLI can raise.
    Terminal,
    /// `structured-agent-session-…` — a chat tab, which it cannot (yet).
    ChatPane,
}

/// Which kind of session this bubble names, or `None` for a key we will not hand to a CLI.
pub(crate) fn jump_kind(session_key: &str) -> Option<JumpKind> {
    let key = clean_session_key(session_key)?;
    if key.starts_with("term_") {
        return Some(JumpKind::Terminal);
    }
    if key.starts_with("structured-agent-session") || key.starts_with("structworker_") {
        return Some(JumpKind::ChatPane);
    }
    None
}

/// Session keys are opaque handles, so the only thing to check is shape: no spaces, no shell
/// metacharacters, and not unbounded. The key is passed as an `argv` entry, never through a
/// shell, but a key we do not recognise is still not worth spawning a process for.
pub(crate) fn clean_session_key(session_key: &str) -> Option<String> {
    let key = session_key.trim();
    if key.is_empty() || key.chars().count() > SESSION_KEY_MAX_CHARS {
        return None;
    }
    let allowed = key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.' | '/'));
    if !allowed {
        return None;
    }
    Some(key.to_string())
}

/// What the clipboard gets when Orca cannot be raised: the pill's own label plus the handle a
/// person can search for in Orca.
pub(crate) fn clipboard_text(tip: &str, session_key: &str) -> Option<String> {
    let tip = tip.trim();
    let key = clean_session_key(session_key)?;
    let mut text = String::new();
    if !tip.is_empty() {
        for line in tip.lines().take(8) {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            text.push_str(line);
            text.push('\n');
        }
    }
    text.push_str(&key);
    let text = text.trim().to_string();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(CLIPBOARD_MAX_CHARS).collect())
}

/// Waits for `child` at most `timeout`, killing and reaping it once the deadline passes.
///
/// `Some(success)` means it exited by itself. `None` means we gave up **and the process is gone**.
/// That distinction is the whole point: this used to be `Command::status()` inside a detached
/// thread with a bare `recv_timeout` on the outside, which bounded only the *wait*. A hanging `orca`
/// (first launch bringing the GUI up, a suspended process) kept its thread and its child alive for
/// as long as it liked, and every click on a bubble added another one (2026-12-10 audit, F3).
/// Polling `try_wait` is what lets "give up" also mean "stop it"; the `wait()` after `kill()` is what
/// reaps it instead of leaving a zombie.
fn wait_with_deadline(child: &mut Child, timeout: Duration) -> Option<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.success()),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(JUMP_POLL_STEP_MS));
            }
            // The handle is unusable (already reaped elsewhere); do not claim success.
            Err(_) => return Some(false),
        }
    }
}

/// Runs the CLI with a deadline. `true` only when it exited successfully in time.
///
/// The thread is off the click handler's path, and now bounded by the same deadline as the caller:
/// the child is killed at `JUMP_TIMEOUT_MS`, so the thread ends with it rather than outliving the
/// bubble that spawned it.
fn run_orca(args: &[&str]) -> bool {
    let (tx, rx) = mpsc::channel();
    let owned: Vec<String> = args.iter().map(|a| (*a).to_string()).collect();
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_millis(JUMP_TIMEOUT_MS);
        let mut candidates = crate::local::orca_bridge::orca_cli_candidates();
        for program in candidates {
            let spawned = Command::new(&program)
                .args(&owned)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
            let Ok(mut child) = spawned else {
                // Not installed under that name: try the next path.
                continue;
            };
            let remaining = deadline.saturating_duration_since(Instant::now());
            // `None` (killed at the deadline) is a failure, exactly like a non-zero exit.
            let _ = tx.send(wait_with_deadline(&mut child, remaining).unwrap_or(false));
            return;
        }
        let _ = tx.send(false);
    });
    rx.recv_timeout(Duration::from_millis(JUMP_TIMEOUT_MS))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn copy_to_clipboard(text: &str) -> bool {
    let Ok(mut child) = Command::new("pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let wrote = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(text.as_bytes()).is_ok(),
        None => false,
    };
    finish_copy(&mut child, wrote)
}

/// Waits for `pbcopy` to take the text, for at most a second. An unbounded wait used to pin a
/// blocking-pool thread for as long as the clipboard helper cared to take (audit of local/5.3.1-2).
const CLIPBOARD_WAIT: Duration = Duration::from_millis(1_000);

fn finish_copy(child: &mut Child, wrote: bool) -> bool {
    wait_with_deadline(child, CLIPBOARD_WAIT).unwrap_or(false) && wrote
}

#[cfg(not(target_os = "macos"))]
fn copy_to_clipboard(_text: &str) -> bool {
    // No clipboard plumbing of our own on the other platforms; the caller reports `failed` and the
    // frontend simply does not flash a ring.
    false
}

/// `jumped` | `copied` | `failed` | `none` — the frontend only uses it for a short ring on the pill.
///
/// Async on purpose: the CLI wait (`recv_timeout`, up to 900 ms) would otherwise run on the Tauri
/// event-loop thread and freeze the pet for as long as a hung `orca` takes.
#[tauri::command]
pub async fn local_orca_jump(session_key: String, tip: String) -> String {
    tauri::async_runtime::spawn_blocking(move || jump_blocking(session_key, tip))
        .await
        .unwrap_or_else(|_| "failed".to_string())
}

/// The blocking half: everything that may wait on a process or the clipboard.
fn jump_blocking(session_key: String, tip: String) -> String {
    if jump_kind(&session_key).is_none() {
        return "none".to_string();
    }
    let Some(key) = clean_session_key(&session_key) else {
        return "none".to_string();
    };
    // Both kinds go through the same switch first: Orca may grow chat support (or already accept a
    // pane key), and a failed attempt costs one timed-out process, not a stuck pet.
    if run_orca(&["terminal", "switch", "--terminal", key.as_str()]) {
        return "jumped".to_string();
    }
    match clipboard_text(&tip, &key) {
        Some(text) if copy_to_clipboard(&text) => "copied".to_string(),
        _ => "failed".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clipboard helper that never exits is given up on, not waited on.
    #[test]
    fn a_stuck_clipboard_helper_is_not_waited_on_forever() {
        let mut child = Command::new("/bin/sleep").arg("30").stdin(Stdio::piped()).spawn().expect("spawn");
        let started = Instant::now();
        assert!(!finish_copy(&mut child, true));
        assert!(started.elapsed() < Duration::from_secs(4), "the wait was not bounded");
    }

    #[test]
    fn only_orca_session_handles_are_jumpable() {
        assert_eq!(
            jump_kind("term_0b040c89-46c3-47c3-ae09-2934e2d43a7d"),
            Some(JumpKind::Terminal)
        );
        assert_eq!(
            jump_kind("  structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499  "),
            Some(JumpKind::ChatPane)
        );
        assert_eq!(jump_kind("structworker_1234"), Some(JumpKind::ChatPane));
        // A hook source ("claude", "codex") is a label, not a handle: nothing to jump to.
        assert_eq!(jump_kind("claude"), None);
        assert_eq!(jump_kind(""), None);
        assert_eq!(jump_kind("term_abc; rm -rf /"), None, "no shell-shaped keys");
        assert_eq!(jump_kind(&"t".repeat(SESSION_KEY_MAX_CHARS + 1)), None);
    }

    /// The deadline has to bound the **process**, not just the wait: a hung CLI used to keep its
    /// thread (and child) alive for as long as it liked, one more per click (audit F3).
    #[test]
    fn a_child_that_outlives_the_deadline_is_killed_and_reaped() {
        let mut child = Command::new("/bin/sleep")
            .arg("5")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("/bin/sleep exists on every macOS and Linux test host");
        let started = Instant::now();
        let answer = wait_with_deadline(&mut child, Duration::from_millis(120));
        let waited = started.elapsed();
        assert_eq!(answer, None, "a child past its deadline is a give-up, not a success");
        assert!(
            waited < Duration::from_secs(2),
            "the test itself must not wait out `sleep 5`: waited {waited:?}"
        );
        // Killed *and* reaped: the handle answers an exit status now instead of reporting "still
        // running", which is what a plain `kill()` without `wait()` would leave behind.
        assert!(
            child.try_wait().expect("handle still usable").is_some(),
            "the child must be gone by the time we give up"
        );
    }

    /// The success half is unchanged: a CLI that exits inside the deadline reports its own status.
    #[test]
    fn a_child_that_finishes_in_time_reports_its_exit_status() {
        let mut ok = Command::new("/bin/sh")
            .arg("-c")
            .arg("exit 0")
            .spawn()
            .expect("/bin/sh exists");
        assert_eq!(
            wait_with_deadline(&mut ok, Duration::from_millis(900)),
            Some(true)
        );
        let mut failed = Command::new("/bin/sh")
            .arg("-c")
            .arg("exit 3")
            .spawn()
            .expect("/bin/sh exists");
        assert_eq!(
            wait_with_deadline(&mut failed, Duration::from_millis(900)),
            Some(false),
            "a non-zero exit is still a failed jump"
        );
    }

    #[test]
    fn the_clipboard_fallback_carries_the_label_and_the_handle() {
        let text = clipboard_text("sockeye · Bash 中… · 2m", "term_abc123").expect("payload");
        assert_eq!(text, "sockeye · Bash 中… · 2m\nterm_abc123");
        // An empty tooltip still leaves the handle, which is the part worth pasting.
        assert_eq!(
            clipboard_text("   ", "term_abc123").as_deref(),
            Some("term_abc123")
        );
        assert_eq!(clipboard_text("x", "   "), None, "no handle, nothing to copy");
        let long = clipboard_text(&"字".repeat(2_000), "term_abc123").expect("payload");
        assert!(long.chars().count() <= CLIPBOARD_MAX_CHARS);
    }

    /// Strips `//` and `/* ... */` comments, so a commented-out call cannot satisfy an assertion.
    /// Only ASCII needles are matched, so copying bytes as chars is enough and cannot panic.
    fn code_without_comments(source: &str) -> String {
        let bytes = source.as_bytes();
        let mut out = String::with_capacity(source.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            } else if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    i += 1;
                }
                i = (i + 2).min(bytes.len());
            } else {
                out.push(bytes[i] as char);
                i += 1;
            }
        }
        out
    }

    /// The wait inside `jump_blocking` is up to 900 ms. If the Tauri command loses its `async` wrapper
    /// or its `spawn_blocking`, that wait comes back onto the event-loop thread and freezes the pet;
    /// the tests above only cover the blocking half, so pin the wrapper's shape at the source.
    #[test]
    fn local_orca_jump_is_async_and_runs_on_the_blocking_pool() {
        // Comments are stripped first: a commented-out call is the regression this must catch.
        let source = code_without_comments(include_str!("orca_jump.rs"));
        // Built by concatenation so this test's own text cannot satisfy the search.
        let needle = ["fn local_orca_", "jump"].concat();
        let start = source.find(&needle).expect("local_orca_jump is gone");
        let open = start + source[start..].find('{').expect("local_orca_jump has no body");
        // rustfmt may wrap the parameter list; compare the signature with every run of whitespace
        // folded to one space so a wrapped `pub async fn` still reads as one signature.
        let signature = source[..open].split_whitespace().collect::<Vec<_>>().join(" ");
        let fn_at = signature.rfind("fn local_orca_jump").expect("local_orca_jump is gone");
        assert!(
            signature[..fn_at].ends_with("pub async "),
            "local_orca_jump is not `pub async fn` (found a synchronous signature): ...{}",
            &signature[fn_at.saturating_sub(40)..]
        );
        let body = &source[open..];
        let end = body.find("\n}").expect("local_orca_jump has no closing brace");
        let body = &body[..end];
        assert!(
            body.lines()
                .any(|line| line.trim_start().starts_with("tauri::async_runtime::spawn_blocking(")),
            "local_orca_jump has no `tauri::async_runtime::spawn_blocking(` call"
        );
    }
}
