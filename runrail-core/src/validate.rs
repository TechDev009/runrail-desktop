//! Shared input validators mirrored between `runrail-desktop-web` and `runraild`.

/// `^[A-Za-z][A-Za-z0-9._:-]{0,255}$`, the engine's own connection id pattern.
pub fn valid_connection_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 256
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// A model id goes to the engine as one argument. It never starts with a hyphen, so it cannot be
/// read as a flag by the engine or by a coding tool the engine starts. Brackets are allowed for
/// Claude Code's context variants, such as `opus[1m]`.
pub fn valid_model_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && !value.starts_with('-')
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(
                    byte,
                    b'.' | b'_' | b'-' | b':' | b'/' | b'@' | b'+' | b'[' | b']'
                )
        })
}

pub fn valid_token(token: &str) -> bool {
    (16..=256).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'~' | b'-'))
}

pub fn valid_method(method: &str) -> bool {
    let bytes = method.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 128
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// A connector id, or `mcp:` and a server name, as the engine's behavior file takes them.
pub fn valid_integration_key(key: &str) -> bool {
    let name = key.strip_prefix("mcp:").unwrap_or(key);
    let mut bytes = name.bytes();
    name.len() <= 64
        && bytes
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

pub fn valid_env_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

pub fn hides_text(value: &str) -> bool {
    value.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                '\u{200B}'..='\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2060}'..='\u{2064}'
                    | '\u{2066}'..='\u{2069}'
                    | '\u{061C}'
                    | '\u{FEFF}'
                    | '\u{00AD}'
            )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_validators_accept_and_reject_expected_inputs() {
        assert!(valid_connection_id("openai-1"));
        assert!(!valid_connection_id("1abc"));
        assert!(valid_model_token("anthropic/claude-sonnet-5-5"));
        assert!(valid_model_token("opus[1m]"));
        assert!(!valid_model_token("--dangerously-skip-permissions"));
        assert!(valid_method("git.pr.create"));
        assert!(!valid_method("../x"));
        assert!(valid_token("0123456789abcdef"));
        assert!(!valid_token("short"));
        assert!(valid_integration_key("mcp:docs"));
        assert!(!valid_integration_key("mcp:"));
        assert!(valid_env_name("OPENAI_API_KEY"));
        assert!(!valid_env_name("1KEY"));
        assert!(hides_text("a\u{202E}b"));
        assert!(!hides_text("plain text"));
    }
}
