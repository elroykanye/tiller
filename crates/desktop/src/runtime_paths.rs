//! Default locations for a user's Tiller data on each desktop platform.
use std::{env, ffi::OsString, path::PathBuf};

pub(crate) fn default_profile() -> Result<PathBuf, &'static str> {
    profile_for(
        env::var_os("HOME"),
        env::var_os("XDG_DATA_HOME"),
        env::var_os("LOCALAPPDATA"),
        env::var_os("USERPROFILE"),
    )
}

#[cfg(target_os = "linux")]
fn profile_for(
    home: Option<OsString>,
    xdg: Option<OsString>,
    _: Option<OsString>,
    _: Option<OsString>,
) -> Result<PathBuf, &'static str> {
    let base = xdg
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            home.map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(".local/share"))
        })
        .ok_or("Set HOME or XDG_DATA_HOME to store the Tiller workspace.")?;
    Ok(base.join("tiller"))
}

#[cfg(target_os = "macos")]
fn profile_for(
    home: Option<OsString>,
    _: Option<OsString>,
    _: Option<OsString>,
    _: Option<OsString>,
) -> Result<PathBuf, &'static str> {
    let home = home
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("Set HOME to store the Tiller workspace.")?;
    Ok(home.join("Library/Application Support/Tiller"))
}

#[cfg(windows)]
fn profile_for(
    _: Option<OsString>,
    _: Option<OsString>,
    local: Option<OsString>,
    user: Option<OsString>,
) -> Result<PathBuf, &'static str> {
    let base = local
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            user.map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join("AppData").join("Local"))
        })
        .ok_or("Set LOCALAPPDATA or USERPROFILE to store the Tiller workspace.")?;
    Ok(base.join("Tiller"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_keeps_xdg_and_home_defaults() {
        assert_eq!(
            profile_for(
                Some("/home/person".into()),
                Some("/data".into()),
                None,
                None
            )
            .unwrap(),
            PathBuf::from("/data/tiller")
        );
        assert_eq!(
            profile_for(
                Some("/home/person".into()),
                Some("relative".into()),
                None,
                None
            )
            .unwrap(),
            PathBuf::from("/home/person/.local/share/tiller")
        );
        assert!(profile_for(None, None, None, None).is_err());
        assert!(profile_for(Some("relative".into()), None, None, None).is_err());
        assert!(profile_for(Some("".into()), Some("relative".into()), None, None).is_err());
        assert_eq!(
            profile_for(Some("relative".into()), Some("/data".into()), None, None).unwrap(),
            PathBuf::from("/data/tiller")
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_uses_application_support() {
        assert_eq!(
            profile_for(Some("/Users/person".into()), None, None, None).unwrap(),
            PathBuf::from("/Users/person/Library/Application Support/Tiller")
        );
        assert!(profile_for(Some("relative".into()), None, None, None).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_uses_local_app_data() {
        assert_eq!(
            profile_for(
                None,
                None,
                Some(r"C:\Users\person\AppData\Local".into()),
                None
            )
            .unwrap(),
            PathBuf::from(r"C:\Users\person\AppData\Local\Tiller")
        );
        assert_eq!(
            profile_for(None, None, None, Some(r"C:\Users\person".into())).unwrap(),
            PathBuf::from(r"C:\Users\person\AppData\Local\Tiller")
        );
        assert!(profile_for(None, None, Some("relative".into()), None).is_err());
    }
}
