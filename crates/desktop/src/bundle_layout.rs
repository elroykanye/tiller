//! Platform-independent mapping from a target to its bundled Node executable.
use std::{
    io,
    path::{Path, PathBuf},
};

pub(crate) fn node(modules: &Path, os: &str, architecture: &str) -> io::Result<PathBuf> {
    let architecture = match architecture {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(io::Error::other("Bundled Pi supports x86-64 and ARM64.")),
    };
    let (platform, executable) = match os {
        "linux" => ("linux", "bin/node"),
        "macos" => ("darwin", "bin/node"),
        "windows" => ("win", "bin/node.exe"),
        _ => return Err(io::Error::other("No bundled Pi runtime for this platform.")),
    };
    Ok(modules
        .join(format!("node-{platform}-{architecture}"))
        .join(executable))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maps_supported_targets_without_assuming_the_host_platform() {
        let modules = Path::new("modules");
        for (os, arch, package, binary) in [
            ("linux", "x86_64", "node-linux-x64", "bin/node"),
            ("macos", "aarch64", "node-darwin-arm64", "bin/node"),
            ("windows", "x86_64", "node-win-x64", "bin/node.exe"),
            ("windows", "aarch64", "node-win-arm64", "bin/node.exe"),
        ] {
            assert_eq!(
                node(modules, os, arch).unwrap(),
                modules.join(package).join(binary)
            );
        }
        assert!(node(modules, "other", "x86_64").is_err());
        assert!(node(modules, "linux", "other").is_err());
    }
}
