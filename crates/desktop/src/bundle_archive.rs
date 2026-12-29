//! Validate the Windows bundle before extracting it into a private profile.
use std::{
    collections::HashSet,
    io::{self, Cursor},
    path::Component,
};

pub(crate) fn validate_windows(bytes: &[u8]) -> io::Result<()> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(Cursor::new(bytes)));
    let mut seen = HashSet::new();
    for item in archive.entries()? {
        let entry = item?;
        let kind = entry.header().entry_type();
        if !kind.is_file() && !kind.is_dir() {
            return Err(io::Error::other(
                "The Windows Pi bundle contains a link or unsupported entry.",
            ));
        }
        let path = entry.path()?;
        let mut parts = Vec::new();
        for component in path.components() {
            let Component::Normal(name) = component else {
                return Err(io::Error::other(
                    "The Windows Pi bundle contains an unsafe path.",
                ));
            };
            let name = name.to_str().ok_or_else(|| {
                io::Error::other("The Windows Pi bundle contains an invalid path.")
            })?;
            if name.contains(':')
                || name.contains('\\')
                || name.ends_with('.')
                || name.ends_with(' ')
                || reserved_windows_name(name)
            {
                return Err(io::Error::other(
                    "The Windows Pi bundle contains an unsafe filename.",
                ));
            }
            parts.push(name.to_lowercase());
        }
        if parts.is_empty() || !seen.insert(parts.join("/")) {
            return Err(io::Error::other(
                "The Windows Pi bundle contains a duplicate or empty path.",
            ));
        }
    }
    Ok(())
}

fn reserved_windows_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        base.strip_prefix(prefix).is_some_and(|digit| {
            matches!(digit, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn fixture(entries: &[(&str, tar::EntryType)]) -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        for (path, kind) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(*kind);
            header.set_mode(0o600);
            header.set_size(0);
            if kind.is_symlink() {
                header.set_link_name("target").unwrap();
            }
            header.set_cksum();
            tar.append_data(&mut header, path, io::empty()).unwrap();
        }
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(&tar.into_inner().unwrap()).unwrap();
        gzip.finish().unwrap()
    }
    #[test]
    fn rejects_links_and_ambiguous_windows_names() {
        assert!(validate_windows(&fixture(&[("modules/a.js", tar::EntryType::Regular)])).is_ok());
        assert!(validate_windows(&fixture(&[("modules/a", tar::EntryType::Symlink)])).is_err());
        assert!(
            validate_windows(&fixture(&[
                ("modules/A", tar::EntryType::Regular),
                ("modules/a", tar::EntryType::Regular)
            ]))
            .is_err()
        );
        assert!(
            validate_windows(&fixture(&[("modules/CON.txt", tar::EntryType::Regular)])).is_err()
        );
        assert!(
            validate_windows(&fixture(&[("modules/x:stream", tar::EntryType::Regular)])).is_err()
        );
    }
}
