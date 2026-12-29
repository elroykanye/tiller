//! Portable names for files in a session's mail spool.
//!
//! Mail keys remain unchanged in records and protocol messages. Only the
//! on-disk filename differs on Windows, where `:` and device names are not
//! valid and filenames are normally case-insensitive.
use sha2::{Digest, Sha256};

/// Return a mailbox filename stem, preserving existing names on Unix.
pub fn stem(key: &str) -> String {
    stem_for(key, cfg!(windows))
}

fn stem_for(key: &str, windows: bool) -> String {
    if !windows {
        return key.to_owned();
    }
    let mut encoded = String::with_capacity(key.len());
    for byte in key.bytes() {
        if byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_' | b'.')
        {
            encoded.push(char::from(byte));
        } else {
            use std::fmt::Write;
            write!(&mut encoded, "%{byte:02X}").expect("writing to a String cannot fail");
        }
    }
    // Escape prefixes make ordinary, reserved and long names disjoint. A
    // literal tilde in the key is percent-encoded above.
    let basename = encoded.split('.').next().unwrap_or("");
    let reserved = matches!(
        basename,
        "con" | "prn" | "aux" | "nul" | "conin%24" | "conout%24"
    ) || (basename.len() == 4
        && (basename.starts_with("com") || basename.starts_with("lpt"))
        && matches!(basename.as_bytes()[3], b'1'..=b'9'));
    if reserved {
        encoded.insert_str(0, "~r");
    }
    // Leave room for suffixes including `.received`; long keys use a bounded
    // digest. The original key is always retained and checked in the envelope.
    if encoded.len() > 220 {
        return format!("~h{:x}", Sha256::digest(key.as_bytes()));
    }
    encoded
}

pub fn envelope(key: impl AsRef<str>) -> String {
    format!("{}.json", stem(key.as_ref()))
}

pub fn receipt(key: impl AsRef<str>) -> String {
    format!("{}.received", stem(key.as_ref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_stems_are_portable_and_distinguish_case_and_escapes() {
        assert_eq!(stem_for("peer:abc", true), "peer%3Aabc");
        assert_eq!(stem_for("team-plan-123", true), "team-plan-123");
        assert_eq!(stem_for("A", true), "%41");
        assert_eq!(stem_for("a", true), "a");
        assert_eq!(stem_for("%41", true), "%2541");
        assert_eq!(stem_for("con", true), "~rcon");
        assert_eq!(stem_for("nul.txt", true), "~rnul.txt");
        assert_eq!(stem_for("~rcon", true), "%7Ercon");
        assert_eq!(stem_for("é", true), "%C3%A9");
        let long = stem_for(&":".repeat(180), true);
        assert!(long.starts_with("~h"));
        assert_eq!(long.len(), 66);
        assert_ne!(long, stem_for(&":".repeat(179), true));
        assert_eq!(stem_for("peer:abc", false), "peer:abc");
    }
}
