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
//! Everything runs off the Tauri thread with a hard deadline: a hung Orca must never freeze the
//! pet's click handler.

#[cfg(target_os = "macos")]
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

/// How long the CLI gets before we give up and fall back to the clipboard.
const JUMP_TIMEOUT_MS: u64 = 900;
/// Longest session key accepted; Orca's own pane keys are well under this.
const SESSION_KEY_MAX_CHARS: usize = 200;
/// Longest clipboard payload; a tooltip is a couple of lines at most.
const CLIPBOARD_MAX_CHARS: usize = 600;

/// Where the `orca` binary lives when it is not on the login `PATH` (the app bundle ships it).
const BUNDLED_ORCA_CLI: &str = "/Applications/Orca.app/Contents/Resources/bin/orca";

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

/// Runs the CLI with a deadline. `true` only when it exited successfully in time.
fn run_orca(args: &[&str]) -> bool {
    let (tx, rx) = mpsc::channel();
    let owned: Vec<String> = args.iter().map(|a| (*a).to_string()).collect();
    std::thread::spawn(move || {
        let mut candidates: Vec<String> = vec!["orca".to_string()];
        if cfg!(target_os = "macos") {
            candidates.push(BUNDLED_ORCA_CLI.to_string());
        }
        for program in candidates {
            let result = Command::new(&program)
                .args(&owned)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            match result {
                Ok(status) => {
                    let _ = tx.send(status.success());
                    return;
                }
                // Not installed under that name: try the next path.
                Err(_) => continue,
            }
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
    child.wait().map(|status| status.success()).unwrap_or(false) && wrote
}

#[cfg(not(target_os = "macos"))]
fn copy_to_clipboard(_text: &str) -> bool {
    // No clipboard plumbing of our own on the other platforms; the caller reports `failed` and the
    // frontend simply does not flash a ring.
    false
}

/// `jumped` | `copied` | `failed` | `none` — the frontend only uses it for a short ring on the pill.
#[tauri::command]
pub fn local_orca_jump(session_key: String, tip: String) -> String {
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
}
