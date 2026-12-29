use flate2::read::GzDecoder;
use std::{env, fs, io, path::Path};
use tiller_server::PiRuntime;

#[cfg(unix)]
#[path = "bundle_unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "bundle_windows.rs"]
mod platform;

const ID: &str = env!("TILLER_PI_BUNDLE_ID");
pub static PI_ARCHIVE: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/pi-",
    env!("TILLER_PI_BUNDLE_ID"),
    ".tar.gz"
));

pub fn install(state: &Path) -> io::Result<PiRuntime> {
    let cache = state.join("bundles");
    let _cache_guard = platform::create_cache(&cache)?;
    let cache = cache.canonicalize()?;
    let root = cache.join(ID);
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(cache.join("install.lock"))?;
    lock.lock()?;
    if !root.is_dir() {
        #[cfg(windows)]
        super::bundle_archive::validate_windows(PI_ARCHIVE)?;
        let stage = cache.join(format!(".{ID}-unpacking"));
        platform::remove_stale_stage(&stage)?;
        {
            let _stage_guard = platform::create_stage(&stage)?;
            tar::Archive::new(GzDecoder::new(PI_ARCHIVE)).unpack(&stage)?;
        }
        // The cache guard and install lock remain held across the rename.
        fs::rename(stage, &root)?;
    }
    let _root_guard = platform::verify_root(&root)?;
    let modules = root.join("node_modules");
    #[cfg(windows)]
    if !modules.join("tiller-native-writer/writer.node").is_file() {
        return Err(io::Error::other(
            "The bundled Windows session writer is missing.",
        ));
    }
    let pi = modules.join("@earendil-works/pi-coding-agent/dist");
    let runtime = PiRuntime {
        node: super::bundle_layout::node(&modules, env::consts::OS, env::consts::ARCH)?,
        cli: pi.join("bundle/cli.js"),
        sdk: pi.join("index.js"),
        claude_bridge: modules.join("claude-code-pi/src/index.ts"),
    };
    if [
        &runtime.node,
        &runtime.cli,
        &runtime.sdk,
        &runtime.claude_bridge,
    ]
    .into_iter()
    .any(|path| !path.is_file())
    {
        return Err(io::Error::other("The bundled Pi runtime is incomplete."));
    }
    Ok(runtime)
}
