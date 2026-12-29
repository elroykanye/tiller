//! Shared project-path policy. Filesystem access still needs a platform guard.
use std::path::{Component, Path};

pub(crate) fn safe_name(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path.components().all(|part| match part {
            Component::Normal(value) => safe_component(&value.to_string_lossy(), cfg!(windows)),
            _ => false,
        })
}

fn safe_component(value: &str, windows: bool) -> bool {
    let name = value.to_ascii_lowercase();
    if windows {
        let stem = name.split('.').next().unwrap_or("");
        let reserved = matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
            || ["com", "lpt"].iter().any(|prefix| {
                stem.strip_prefix(prefix).is_some_and(|digit| {
                    matches!(digit, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
                })
            });
        if reserved || name.contains(':') || name.ends_with('.') || name.ends_with(' ') {
            return false;
        }
    }
    !matches!(
        name.as_str(),
        ".git"
            | ".pi"
            | ".secrets"
            | ".elivo-secrets"
            | ".credentials"
            | ".ssh"
            | ".aws"
            | ".gnupg"
            | ".npmrc"
            | ".netrc"
            | "auth.json"
            | "credentials.json"
            | ".credentials.json"
            | "credentials.db"
            | "node_modules"
            | ".env"
    ) && !name.starts_with(".env.")
        && ![".key", ".pem", ".pfx", ".p12"]
            .iter()
            .any(|ext| name.ends_with(ext))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn common_secret_names_are_denied_on_all_platforms() {
        for name in [".git", ".env.production", "AUTH.JSON", "private.PEM"] {
            assert!(!safe_component(name, false));
            assert!(!safe_component(name, true));
        }
        assert!(safe_name(Path::new("src/lib.rs")));
        assert!(!safe_name(Path::new("../private")));
    }
    #[test]
    fn windows_aliases_and_devices_are_denied() {
        for name in [".git.", ".env ", "file.txt:secret", "CON.txt", "LPT1.log"] {
            assert!(!safe_component(name, true), "{name}");
        }
        assert!(safe_component("console.txt", true));
        assert!(safe_component("report:2026", false));
    }
}
