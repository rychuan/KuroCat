//! LOCAL FORK — hides secrets in text an agent hands us before that text is shown or copied.
//!
//! A tool's command can carry a credential: `curl -H "Authorization: Bearer sk-…"`, a URL with
//! `token=…`, `sshpass -p` and the like. The Orca bridge plugin already blanks these before it
//! sends a detail line (see `redactToolSecrets` in `orca-plugin/kurocat-bridge/src/kurocat.ts`).
//! The command-line hook path reaches the same screen through Rust, so the same rule lives here.
//!
//! Written by hand rather than with a regex crate: the backend does not depend on one, and these
//! two patterns are short enough to scan for directly. Keep the two implementations in step.

/// Whether a byte may appear in a bearer token.
fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-')
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')
}

fn eq_ignore_case(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.to_ascii_lowercase() == y.to_ascii_lowercase())
}

/// The keys whose value is a secret, in any letter case.
fn is_secret_key(key: &[u8]) -> bool {
    const KEYS: [&[u8]; 7] = [
        b"password",
        b"passwd",
        b"token",
        b"secret",
        b"apikey",
        b"api_key",
        b"api-key",
    ];
    KEYS.iter().any(|k| eq_ignore_case(key, k))
}

/// The same rule as the bridge: a `Bearer` token of eight or more token characters is replaced,
/// and the value after `password`, `token`, `secret` or an API key (with `:` or `=` between) is
/// replaced. Everything else is copied as it was.
pub fn redact_secrets(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' {
            let start = i;
            let mut word_end = i;
            while word_end < bytes.len() && is_word_byte(bytes[word_end]) {
                word_end += 1;
            }

            // `Bearer <token>`
            if word_end - start == 6 && eq_ignore_case(&bytes[start..word_end], b"bearer") {
                let mut token_start = word_end;
                while token_start < bytes.len() && bytes[token_start].is_ascii_whitespace() {
                    token_start += 1;
                }
                let mut token_end = token_start;
                while token_end < bytes.len() && is_token_byte(bytes[token_end]) {
                    token_end += 1;
                }
                if token_start > word_end && token_end - token_start >= 8 {
                    out.push_str(&raw[start..token_start]);
                    out.push_str("***");
                    i = token_end;
                    continue;
                }
            }

            // `<key> := <value>`
            if is_secret_key(&bytes[start..word_end]) {
                let mut p = word_end;
                while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
                    p += 1;
                }
                if p < bytes.len() && matches!(bytes[p], b':' | b'=') {
                    p += 1;
                    while p < bytes.len() && matches!(bytes[p], b' ' | b'\t') {
                        p += 1;
                    }
                    let value_start = p;
                    while p < bytes.len()
                        && !bytes[p].is_ascii_whitespace()
                        && !matches!(bytes[p], b',' | b'\'' | b'"' | b'&' | b';')
                    {
                        p += 1;
                    }
                    if p > value_start {
                        out.push_str(&raw[start..value_start]);
                        out.push_str("***");
                        i = p;
                        continue;
                    }
                }
            }

            out.push_str(&raw[start..word_end]);
            i = word_end;
            continue;
        }

        // Copy any other character whole, including one that is several bytes long.
        let len = utf8_char_len(bytes[i]);
        out.push_str(&raw[i..(i + len).min(raw.len())]);
        i += len;
    }
    out
}

fn utf8_char_len(first: u8) -> usize {
    match first {
        0x00..=0x7F => 1,
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        _ => 4,
    }
}

/// One line of an agent's tool detail, with secrets blanked, ready to be shown or copied.
pub fn clean_detail(raw: &str, max_chars: usize) -> Option<String> {
    crate::mcp::clean_ask_text(&redact_secrets(raw), max_chars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_tokens_are_blanked() {
        assert_eq!(
            redact_secrets("curl -H \"Authorization: Bearer sk-abcDEF123456\" https://x.test"),
            "curl -H \"Authorization: Bearer ***\" https://x.test"
        );
        assert_eq!(redact_secrets("bearer AbCdEfGh1234"), "bearer ***");
        // Too short to be a token: left alone.
        assert_eq!(redact_secrets("Bearer abc"), "Bearer abc");
        // No token after the word: left alone.
        assert_eq!(redact_secrets("Bearer of the ring"), "Bearer of the ring");
    }

    #[test]
    fn secret_values_after_a_key_are_blanked() {
        for (raw, expected) in [
            ("https://x.test/api?token=abc123def&user=me", "https://x.test/api?token=***&user=me"),
            ("PASSWORD: hunter2", "PASSWORD: ***"),
            ("secret='q'", "secret='q'"),
            ("api_key=KEY_abc123", "api_key=***"),
            ("api-key: KEY_abc123", "api-key: ***"),
            ("password = hunter2 and more", "password = *** and more"),
        ] {
            assert_eq!(redact_secrets(raw), expected, "{raw}");
        }
    }

    #[test]
    fn ordinary_text_is_left_alone() {
        for (raw, expected) in [
            ("tokens are useful", "tokens are useful"),
            ("password: ", "password: "),
            ("the password is hunter2", "the password is hunter2"),
            ("cargo test --lib", "cargo test --lib"),
            ("编辑 src/本地.rs", "编辑 src/本地.rs"),
            ("emoji 🐈 done", "emoji 🐈 done"),
        ] {
            assert_eq!(redact_secrets(raw), expected, "{raw}");
        }
    }

    #[test]
    fn a_detail_line_is_redacted_before_it_is_shortened() {
        let line = clean_detail("git push https://oauth2:glpat-abcdefgh12345@gitlab.example.com", 220);
        // The URL form of a credential is not one of the two patterns; what is covered is the key form.
        assert_eq!(line.as_deref(), Some("git push https://oauth2:glpat-abcdefgh12345@gitlab.example.com"));
        let line = clean_detail("export API_KEY=sk-live-abcdefgh1234567890 then run", 30);
        assert_eq!(line.as_deref(), Some("export API_KEY=*** then run"));
    }
}
