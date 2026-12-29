//! Windows executable identity and content checks for script approvals.
use super::*;
use std::os::windows::{
    ffi::{OsStrExt, OsStringExt},
    fs::OpenOptionsExt,
    io::AsRawHandle,
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, GetFileInformationByHandle, GetLongPathNameW,
};
use windows_sys::Win32::{Foundation::LocalFree, UI::Shell::CommandLineToArgvW};

pub(super) fn split(command: &str) -> Result<Vec<String>, String> {
    if command.trim().is_empty() || command.contains('\0') {
        return Err("The script command has invalid quoting.".into());
    }
    let mut quoted = false;
    let mut slashes = 0usize;
    for character in command.chars() {
        if character == '\\' {
            slashes += 1;
            continue;
        }
        if character == '"' && slashes % 2 == 0 {
            quoted = !quoted;
        }
        slashes = 0;
    }
    if quoted {
        return Err("The script command has invalid quoting.".into());
    }
    let wide: Vec<u16> = command.encode_utf16().chain(std::iter::once(0)).collect();
    let mut count = 0;
    // SAFETY: wide is NUL-terminated and count is writable.
    let raw = unsafe { CommandLineToArgvW(wide.as_ptr(), &mut count) };
    if raw.is_null() {
        return Err("The script command has invalid quoting.".into());
    }
    let result = (|| {
        if !(0..=64).contains(&count) {
            return Err("Too many script arguments.".to_string());
        }
        let mut arguments = Vec::with_capacity(count as usize);
        for index in 0..count as usize {
            // SAFETY: the API returns count pointers to NUL-terminated UTF-16 strings.
            let pointer = unsafe { *raw.add(index) };
            if pointer.is_null() {
                return Err("The script command has invalid quoting.".to_string());
            }
            let mut length = 0usize;
            while length < wide.len() && unsafe { *pointer.add(length) } != 0 {
                length += 1;
            }
            if length == wide.len() {
                return Err("The script command has invalid quoting.".to_string());
            }
            let text = String::from_utf16(unsafe { std::slice::from_raw_parts(pointer, length) })
                .map_err(|_| "The script command has invalid quoting.".to_string())?;
            arguments.push(text);
        }
        Ok(arguments)
    })();
    // SAFETY: CommandLineToArgvW returned one LocalAlloc allocation.
    unsafe { LocalFree(raw.cast()) };
    result
}

#[derive(PartialEq, Eq)]
struct Stamp {
    volume: u32,
    index: u64,
    size: u64,
    modified: u64,
}

fn stamp(file: &fs::File) -> io::Result<Stamp> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info points to writable storage.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || info.nNumberOfLinks != 1
        || index == 0
    {
        return Err(io::Error::other(
            "Expected a regular single-link executable",
        ));
    }
    Ok(Stamp {
        volume: info.dwVolumeSerialNumber,
        index,
        size: (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow),
        modified: (u64::from(info.ftLastWriteTime.dwHighDateTime) << 32)
            | u64::from(info.ftLastWriteTime.dwLowDateTime),
    })
}

fn comparable(path: &Path) -> Option<String> {
    let value = path.to_str()?.replace('/', "\\");
    let value = if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(local) = value.strip_prefix(r"\\?\") {
        local.to_owned()
    } else {
        value
    };
    Some(value)
}

fn expand_short_names(path: &Path) -> io::Result<PathBuf> {
    let input: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: input is NUL-terminated; a null output requests the required size.
    let needed = unsafe { GetLongPathNameW(input.as_ptr(), std::ptr::null_mut(), 0) };
    if needed == 0 {
        return Err(io::Error::last_os_error());
    }
    if needed > 32768 {
        return Err(io::Error::other("Executable path is too long"));
    }
    let mut output = vec![0u16; needed as usize + 1];
    // SAFETY: the buffer is writable for the specified number of UTF-16 units.
    let length =
        unsafe { GetLongPathNameW(input.as_ptr(), output.as_mut_ptr(), output.len() as u32) };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length as usize >= output.len() {
        return Err(io::Error::other("Executable path changed"));
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(
        &output[..length as usize],
    )))
}

fn open(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

pub(super) fn fingerprint(path: &Path) -> Result<(u64, u64, String), String> {
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let canonical = path
        .canonicalize()
        .map_err(|_| "The script executable is unavailable.")?;
    let expanded = expand_short_names(path).map_err(|_| "The script executable is unavailable.")?;
    if !matches!(extension.to_ascii_lowercase().as_str(), "exe" | "com")
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        || !comparable(&expanded)
            .zip(comparable(&canonical))
            .is_some_and(|(given, actual)| given.eq_ignore_ascii_case(&actual))
    {
        return Err("Choose a real, executable script file under 64 MiB.".into());
    }
    let mut file = open(path).map_err(|_| "Could not read the script executable.")?;
    let before = stamp(&file).map_err(|_| "Could not inspect the script executable.")?;
    if before.size > 64 * 1024 * 1024 {
        return Err("The script executable is too large.".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    let mut total = 0u64;
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Could not read the script executable.")?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > 64 * 1024 * 1024 {
            return Err("The script executable is too large.".into());
        }
        hash.update(&buffer[..count]);
    }
    let after = stamp(&file).map_err(|_| "Could not inspect the script executable.")?;
    let current = open(path)
        .and_then(|file| stamp(&file))
        .map_err(|_| "The script executable changed.")?;
    if before != after || before != current {
        return Err("The script executable changed while it was checked.".into());
    }
    Ok((
        u64::from(before.volume),
        before.index,
        format!("{:x}", hash.finalize()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_fingerprint_changes_and_rejects_hard_links() {
        use std::io::Write;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tool.exe");
        fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
        let canonical = path.canonicalize().unwrap();
        assert!(
            comparable(&expand_short_names(&path).unwrap())
                .zip(comparable(&canonical))
                .is_some_and(|(given, actual)| given.eq_ignore_ascii_case(&actual)),
            "path={path:?}, canonical={canonical:?}"
        );
        let first = fingerprint(&path).unwrap();
        assert_eq!(first, fingerprint(&path).unwrap());
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"fixture")
            .unwrap();
        assert_ne!(first.2, fingerprint(&path).unwrap().2);
        let junction = root.path().join("junction");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(root.path())
            .status()
            .unwrap();
        assert!(status.success());
        assert!(fingerprint(&junction.join("tool.exe")).is_err());
        fs::remove_dir(junction).unwrap();
        fs::hard_link(&path, root.path().join("alias.exe")).unwrap();
        assert!(fingerprint(&path).is_err());
    }

    #[test]
    fn windows_interpreters_require_an_approved_script_file() {
        assert!(super::super::named_files(&[r"C:\tools\node.exe".into()]).is_err());
    }

    #[test]
    fn windows_command_arguments_preserve_backslashes_and_spaces() {
        let args = split(r#""C:\Program Files\node.exe" "C:\work\tool.js" --flag"#).unwrap();
        assert_eq!(
            args,
            [r"C:\Program Files\node.exe", r"C:\work\tool.js", "--flag"]
        );
        assert!(split("").is_err());
        assert!(split(r#""C:\tools\node.exe" "unterminated"#).is_err());
    }

    #[tokio::test]
    async fn approved_windows_script_streams_and_times_out() {
        let root = tempfile::tempdir().unwrap();
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        let path = root.path().join("cmd.exe");
        fs::copy(system.join("System32").join("cmd.exe"), &path).unwrap();
        let script = |command: &str| Script {
            name: "fixture".into(),
            command: format!("\"{}\" /D /C {command}", path.display()),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        let echo = script("echo hello");
        let result = super::super::execute(
            &echo,
            &echo.pin().unwrap(),
            &[],
            &[],
            root.path(),
            std::time::Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(result.exit_code, Some(0));
        assert!(result.stdout.contains("hello"));
        let slow = script("ping 127.0.0.1 -n 30");
        let result = super::super::execute(
            &slow,
            &slow.pin().unwrap(),
            &[],
            &[],
            root.path(),
            std::time::Duration::from_millis(300),
        )
        .await
        .unwrap();
        assert!(result.timed_out);
        assert!(result.elapsed_ms < 5000);
    }
}
