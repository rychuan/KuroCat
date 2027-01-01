//! LOCAL FORK — redacts bearer tokens and key=value secrets before display or copy.

fn is_token_byte(b: u8) -> bool { b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-') }
fn is_word_byte(b: u8) -> bool { b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-') }
fn skip(b: &[u8], mut i: usize, pred: impl Fn(u8) -> bool) -> usize {
    while i < b.len() && pred(b[i]) { i += 1; }
    i
}

fn is_secret_key(key: &[u8]) -> bool {
    [b"password".as_slice(), b"passwd", b"token", b"secret", b"apikey", b"api_key", b"api-key"]
        .iter().any(|k| key.eq_ignore_ascii_case(k))
}

pub fn redact_secrets(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' {
            let word_end = skip(bytes, i, is_word_byte);
            let word = &bytes[i..word_end];
            if word.eq_ignore_ascii_case(b"bearer") {
                let tok_start = skip(bytes, word_end, |b| b.is_ascii_whitespace());
                let tok_end = skip(bytes, tok_start, is_token_byte);
                if tok_start > word_end && tok_end - tok_start >= 8 {
                    out.push_str(&raw[i..tok_start]);
                    out.push_str("***");
                    i = tok_end;
                    continue;
                }
            }
            if is_secret_key(word) {
                let mut p = skip(bytes, word_end, |b| matches!(b, b' ' | b'\t'));
                if p < bytes.len() && matches!(bytes[p], b':' | b'=') {
                    let val_start = skip(bytes, p + 1, |b| matches!(b, b' ' | b'\t'));
                    p = skip(bytes, val_start, |b| !b.is_ascii_whitespace() && !matches!(b, b',' | b'\'' | b'"' | b'&' | b';'));
                    if p > val_start {
                        out.push_str(&raw[i..val_start]);
                        out.push_str("***");
                        i = p;
                        continue;
                    }
                }
            }
            out.push_str(&raw[i..word_end]);
            i = word_end;
            continue;
        }
        let ch = raw[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn clean_detail(raw: &str, max_chars: usize) -> Option<String> {
    crate::mcp::clean_ask_text(&redact_secrets(raw), max_chars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_bearer_and_keys_while_leaving_ordinary_text() {
        for (raw, want) in [
            ("curl -H \"Authorization: Bearer sk-abcDEF123456\" https://x.test", "curl -H \"Authorization: Bearer ***\" https://x.test"),
            ("bearer AbCdEfGh1234", "bearer ***"),
            ("Bearer abc", "Bearer abc"),
            ("Bearer of the ring", "Bearer of the ring"),
            ("https://x.test/api?token=abc123def&user=me", "https://x.test/api?token=***&user=me"),
            ("PASSWORD: hunter2", "PASSWORD: ***"),
            ("secret='q'", "secret='q'"),
            ("api_key=KEY_abc123", "api_key=***"),
            ("api-key: KEY_abc123", "api-key: ***"),
            ("password = hunter2 and more", "password = *** and more"),
            ("tokens are useful", "tokens are useful"),
            ("password: ", "password: "),
            ("the password is hunter2", "the password is hunter2"),
            ("cargo test --lib", "cargo test --lib"),
            ("编辑 src/本地.rs", "编辑 src/本地.rs"),
            ("emoji 🐈 done", "emoji 🐈 done"),
        ] { assert_eq!(redact_secrets(raw), want, "{raw}"); }

        assert_eq!(clean_detail("git push https://oauth2:glpat-abcdefgh12345@gitlab.example.com", 220).as_deref(),
            Some("git push https://oauth2:glpat-abcdefgh12345@gitlab.example.com"));
        assert_eq!(clean_detail("export API_KEY=sk-live-abcdefgh1234567890 then run", 30).as_deref(),
            Some("export API_KEY=*** then run"));
    }
}
