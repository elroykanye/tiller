use flate2::read::GzDecoder;
use std::{env, fs, io, os::unix::fs::DirBuilderExt, path::Path};
use tiller_server::PiRuntime;

const ID: &str = env!("TILLER_PI_BUNDLE_ID");
pub static PI_ARCHIVE: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/pi-",
    env!("TILLER_PI_BUNDLE_ID"),
    ".tar.gz"
));

pub fn install(state: &Path) -> io::Result<PiRuntime> {
    let cache = state.join("bundles");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&cache)?;
    let cache = cache.canonicalize()?;
    let root = cache.join(ID);
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(cache.join("install.lock"))?;
    lock.lock()?;
    if !root.is_dir() {
        let stage = cache.join(format!(".{ID}-unpacking"));
        if stage.is_dir() {
            fs::remove_dir_all(&stage)?;
        }
        fs::DirBuilder::new().mode(0o700).create(&stage)?;
        tar::Archive::new(GzDecoder::new(PI_ARCHIVE)).unpack(&stage)?;
        fs::rename(stage, &root)?;
    }
    let architecture = match env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => {
            return Err(io::Error::other("Bundled Pi supports x86-64 and ARM64."));
        }
    };
    let platform = match env::consts::OS {
        "linux" => "linux",
        "macos" => "darwin",
        _ => return Err(io::Error::other("No bundled Pi runtime for this platform.")),
    };
    let modules = root.join("node_modules");
    let pi = modules.join("@earendil-works/pi-coding-agent/dist");
    let runtime = PiRuntime {
        node: modules.join(format!("node-{platform}-{architecture}/bin/node")),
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
