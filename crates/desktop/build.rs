#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
use std::{
    env, fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    println!("cargo:rerun-if-env-changed=TILLER_BUILD_ID");
    stage_managed_vince();
    bundle_pi();
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web");
    for path in [
        "app",
        "next.config.ts",
        "package.json",
        "package-lock.json",
        "scripts/build-desktop.mjs",
        "tsconfig.json",
    ] {
        println!("cargo:rerun-if-changed={}", web.join(path).display());
    }
    if web.join("public").is_dir() {
        println!("cargo:rerun-if-changed={}", web.join("public").display());
    }

    let status = Command::new(if cfg!(windows) { "npm.cmd" } else { "npm" })
        .args(["run", "build:desktop"])
        .current_dir(&web)
        .status()
        .expect("npm is needed to compile the desktop UI");
    assert!(
        status.success(),
        "Build the Next.js UI after installing web dependencies with npm ci."
    );
    #[cfg(feature = "tauri-proof")]
    tauri_build::try_build(
        tauri_build::Attributes::new().config_path("tauri-proof/tauri.conf.json"),
    )
    .expect("Could not prepare the Tauri proof");
}

fn stage_managed_vince() {
    if !matches!(env::var("CARGO_CFG_TARGET_OS").as_deref(), Ok("linux")) {
        return;
    }
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = repo.join("scripts/stage-private-python.py");
    let gate = Path::new(env!("CARGO_MANIFEST_DIR")).join("vince/vince-gate-0.15.2.zip");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo build directory"));
    println!("cargo:rerun-if-env-changed=TILLER_PYTHON_ARCHIVE");
    println!("cargo:rerun-if-changed={}", script.display());
    println!("cargo:rerun-if-changed={}", gate.display());
    let status = Command::new("python3")
        .arg(script)
        .args(["--platform", "linux", "--arch"])
        .arg(env::var("CARGO_CFG_TARGET_ARCH").expect("target architecture"))
        .arg("--output")
        .arg(out.join("tiller-private-python.tar.gz"))
        .arg("--gate")
        .arg(gate)
        .arg("--manifest")
        .arg(out.join("tiller-vince-manifest.json"))
        .status()
        .expect("Python is required to stage the pinned runtime at build time");
    assert!(
        status.success(),
        "Could not verify the pinned Python and Vince Gate runtimes."
    );
}

fn bundle_pi() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("pi");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo build directory"));
    let mut hash = DefaultHasher::new();
    "pi-runtime-tar-v2".hash(&mut hash);
    // Tiller's streaming copy of claude-code-pi (pi/claude-code-pi) is installed as a link from node_modules, so its
    // files are part of the bundle's identity and are archived next to node_modules.
    for name in [
        "package.json",
        "package-lock.json",
        "claude-code-pi/package.json",
        "claude-code-pi/README.md",
        "claude-code-pi/src/index.ts",
        "patches/pi-turn-owner-1.4.0-modular.patch",
        "patches/pi-turn-owner-1.4.0-modular.manifest.json",
        "patches/apply-modular-staged.mjs",
        "patches/apply-bundle-candidate.mjs",
        "patches/apply-gpt-ordering-staged.mjs",
        "patches/verify-stage.mjs",
    ] {
        let file = root.join(name);
        println!("cargo:rerun-if-changed={}", file.display());
        name.hash(&mut hash);
        fs::read(&file)
            .expect("bundled Pi dependency lock")
            .hash(&mut hash);
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        if cfg!(windows) {
            "windows-pi-tar-v1"
        } else {
            "macos-pi-tar-v1"
        }
        .hash(&mut hash);
        let node_stager = root.join("../../../scripts/stage-node-runtime.py");
        println!("cargo:rerun-if-changed={}", node_stager.display());
        fs::read(node_stager)
            .expect("pinned macOS Node staging script")
            .hash(&mut hash);
    }
    env::var("TARGET").expect("Cargo target").hash(&mut hash);
    #[cfg(windows)]
    let writer_addon = {
        println!("cargo:rerun-if-env-changed=TILLER_WINDOWS_WRITER_ADDON");
        let path = PathBuf::from(env::var_os("TILLER_WINDOWS_WRITER_ADDON").expect(
            "Build the Windows writer addon first using scripts/build-windows-desktop.ps1",
        ));
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(&path).expect("read the Windows writer addon");
        assert!(bytes.starts_with(b"MZ"), "Invalid Windows writer addon");
        bytes.hash(&mut hash);
        path
    };
    assert_eq!(
        env::var("TARGET").ok(),
        env::var("HOST").ok(),
        "Build the bundled Pi runtime on its target architecture."
    );
    let id = format!("{:016x}", hash.finish());
    println!("cargo:rustc-env=TILLER_PI_BUNDLE_ID={id}");
    let archive = out.join(format!("pi-{id}.tar.gz"));
    if archive.is_file() {
        return;
    }
    // npm and both patchers work only in a private disposable tree, never the source checkout or an installed profile.
    let stage = out.join(format!("pi-stage-{id}-{}", std::process::id()));
    #[cfg(unix)]
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&stage)
        .expect("create private Pi staging tree");
    #[cfg(windows)]
    let stage_guard = tiller_native_sessions::windows_private_dir::create_new(&stage)
        .expect("create private Pi staging tree");
    struct Staging {
        path: PathBuf,
        #[cfg(windows)]
        guard: Option<std::os::windows::io::OwnedHandle>,
    }
    impl Drop for Staging {
        fn drop(&mut self) {
            #[cfg(windows)]
            drop(self.guard.take());
            let _ = fs::remove_dir_all(&self.path);
        }
    }
    let _staging = Staging {
        path: stage.clone(),
        #[cfg(windows)]
        guard: Some(stage_guard),
    };
    fs::create_dir_all(stage.join("claude-code-pi/src"))
        .expect("create Pi bridge staging directory");
    for name in [
        "package.json",
        "package-lock.json",
        "claude-code-pi/package.json",
        "claude-code-pi/README.md",
        "claude-code-pi/src/index.ts",
    ] {
        fs::copy(root.join(name), stage.join(name)).expect("copy pinned Pi staging input");
    }
    let status = Command::new(if cfg!(windows) { "npm.cmd" } else { "npm" })
        .args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"])
        .current_dir(&stage)
        .status()
        .expect("npm is required to build the Pi bundle");
    assert!(
        status.success(),
        "Could not install pinned Pi build dependencies."
    );
    #[cfg(windows)]
    {
        let addon_dir = stage.join("node_modules/tiller-native-writer");
        fs::create_dir(&addon_dir).expect("create writer addon directory");
        fs::copy(&writer_addon, addon_dir.join("writer.node"))
            .expect("stage the Windows writer addon");
    }
    for name in [
        "apply-modular-staged.mjs",
        "apply-bundle-candidate.mjs",
        "apply-gpt-ordering-staged.mjs",
    ] {
        let status = Command::new("node")
            .arg(root.join("patches").join(name))
            .arg(&stage)
            .status()
            .expect("node is required to apply the pinned Pi patch");
        assert!(
            status.success(),
            "Could not verify and apply the pinned Pi patch: {name}"
        );
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        let architecture = match env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "x64",
            other => panic!("Unsupported runtime architecture: {other}"),
        };
        let stager = root.join("../../../scripts/stage-node-runtime.py");
        let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
            .arg(stager)
            .arg("--stage")
            .arg(&stage)
            .args([
                "--platform",
                if cfg!(windows) { "win" } else { "darwin" },
                "--arch",
                architecture,
            ])
            .status()
            .expect("Python 3 is required to stage the pinned macOS Node runtime");
        assert!(status.success(), "Could not stage the macOS Node runtime.");
    }
    let staged_archive = archive.with_extension(format!("{}.tmp", std::process::id()));
    struct StagedArchive(PathBuf);
    impl Drop for StagedArchive {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let _staged_archive = StagedArchive(staged_archive.clone());
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("tar")
        .arg("-C")
        .arg(&stage)
        .args([
            "--sort=name",
            "--mtime=@0",
            "--owner=0",
            "--group=0",
            "--numeric-owner",
            "--mode=u=rwX,go=rX",
            "--use-compress-program=gzip -n -1",
            "-cf",
        ])
        .arg(&staged_archive)
        .arg("node_modules")
        .arg("claude-code-pi")
        .status()
        .expect("tar and gzip are required to package Pi");
    #[cfg(all(unix, not(target_os = "macos")))]
    assert!(status.success(), "Could not archive the Pi runtime.");
    #[cfg(target_os = "macos")]
    archive_macos_bundle(&stage, &staged_archive).expect("Could not archive the Pi runtime");
    #[cfg(windows)]
    archive_windows_bundle(&stage, &staged_archive).expect("Could not archive the Pi runtime");
    fs::rename(staged_archive, archive).expect("publish Pi bundle");
}

#[cfg(target_os = "macos")]
fn archive_macos_bundle(stage: &Path, output: &Path) -> std::io::Result<()> {
    use flate2::{Compression, GzBuilder};
    use std::io;
    use tar::{Builder, HeaderMode};

    fn append<W: io::Write>(archive: &mut Builder<W>, root: &Path, path: &Path) -> io::Result<()> {
        let metadata = fs::symlink_metadata(path)?;
        if metadata.file_type().is_symlink() && !path.canonicalize()?.starts_with(root) {
            return Err(io::Error::other(
                "Pi bundle link leaves its staging directory",
            ));
        }
        let name = path.strip_prefix(root).map_err(io::Error::other)?;
        archive.append_path_with_name(path, name)?;
        if metadata.is_dir() {
            let mut entries = fs::read_dir(path)?.collect::<Result<Vec<_>, _>>()?;
            entries.sort_by_key(|entry| entry.file_name());
            for entry in entries {
                append(archive, root, &entry.path())?;
            }
        }
        Ok(())
    }

    let root = stage.canonicalize()?;
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)?;
    let encoder = GzBuilder::new().mtime(0).write(file, Compression::fast());
    let mut archive = Builder::new(encoder);
    archive.mode(HeaderMode::Deterministic);
    archive.follow_symlinks(false);
    for name in ["node_modules", "claude-code-pi"] {
        append(&mut archive, &root, &root.join(name))?;
    }
    archive.into_inner()?.finish()?;
    Ok(())
}

#[cfg(windows)]
fn archive_windows_bundle(stage: &Path, output: &Path) -> std::io::Result<()> {
    use flate2::{Compression, GzBuilder};
    use std::{collections::HashSet, io};
    use tar::{Builder, HeaderMode};

    fn append<W: io::Write>(
        archive: &mut Builder<W>,
        root: &Path,
        path: &Path,
        parents: &mut HashSet<PathBuf>,
    ) -> io::Result<()> {
        let target = path.canonicalize()?;
        if !target.starts_with(root) {
            return Err(io::Error::other(
                "Pi bundle link leaves its staging directory",
            ));
        }
        let metadata = fs::metadata(path)?;
        let name = path.strip_prefix(root).map_err(io::Error::other)?;
        if metadata.is_dir() {
            if !parents.insert(target.clone()) {
                return Err(io::Error::other("Pi bundle contains a directory cycle"));
            }
            // Materialize internal links: installing the archive must not require
            // Windows symlink privileges or leave a junction in the profile.
            archive.append_path_with_name(path, name)?;
            let mut entries = fs::read_dir(path)?.collect::<Result<Vec<_>, _>>()?;
            entries.sort_by_key(|entry| entry.file_name());
            for entry in entries {
                append(archive, root, &entry.path(), parents)?;
            }
            parents.remove(&target);
        } else if metadata.is_file() {
            archive.append_path_with_name(path, name)?;
        } else {
            return Err(io::Error::other(
                "Pi bundle contains an unsupported file type",
            ));
        }
        Ok(())
    }

    let root = stage.canonicalize()?;
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)?;
    let encoder = GzBuilder::new().mtime(0).write(file, Compression::fast());
    let mut archive = Builder::new(encoder);
    archive.mode(HeaderMode::Deterministic);
    archive.follow_symlinks(true);
    let mut parents = HashSet::new();
    for name in ["node_modules", "claude-code-pi"] {
        append(&mut archive, &root, &root.join(name), &mut parents)?;
    }
    archive.into_inner()?.finish()?;
    Ok(())
}
