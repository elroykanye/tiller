use std::{
    env, fs,
    hash::{DefaultHasher, Hash, Hasher},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    println!("cargo:rerun-if-env-changed=TILLER_BUILD_ID");
    bundle_pi();
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web");
    for path in [
        "app",
        "next.config.ts",
        "package.json",
        "package-lock.json",
        "tsconfig.json",
    ] {
        println!("cargo:rerun-if-changed={}", web.join(path).display());
    }
    if web.join("public").is_dir() {
        println!("cargo:rerun-if-changed={}", web.join("public").display());
    }

    let status = Command::new("npm")
        .args(["run", "build:desktop"])
        .current_dir(&web)
        .status()
        .expect("npm is needed to compile the desktop UI");
    assert!(
        status.success(),
        "Build the Next.js UI after installing web dependencies with npm ci."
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
    ] {
        let file = root.join(name);
        println!("cargo:rerun-if-changed={}", file.display());
        name.hash(&mut hash);
        fs::read(&file)
            .expect("bundled Pi dependency lock")
            .hash(&mut hash);
    }
    env::var("TARGET").expect("Cargo target").hash(&mut hash);
    assert_eq!(
        env::var("TARGET").ok(),
        env::var("HOST").ok(),
        "Build the bundled Linux runtime on its target architecture."
    );
    let id = format!("{:016x}", hash.finish());
    println!("cargo:rustc-env=TILLER_PI_BUNDLE_ID={id}");
    let archive = out.join(format!("pi-{id}.tar.gz"));
    if archive.is_file() {
        return;
    }
    // npm and both patchers work only in a private disposable tree, never the source checkout or an installed profile.
    let stage = out.join(format!("pi-stage-{id}-{}", std::process::id()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&stage)
        .expect("create private Pi staging tree");
    struct Staging(PathBuf);
    impl Drop for Staging {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _staging = Staging(stage.clone());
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
    let status = Command::new("npm")
        .args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"])
        .current_dir(&stage)
        .status()
        .expect("npm is required to build the Pi bundle");
    assert!(
        status.success(),
        "Could not install pinned Pi build dependencies."
    );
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
    let staged_archive = archive.with_extension("tmp");
    struct StagedArchive(PathBuf);
    impl Drop for StagedArchive {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let _staged_archive = StagedArchive(staged_archive.clone());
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
    assert!(status.success(), "Could not archive the Pi runtime.");
    fs::rename(staged_archive, archive).expect("publish Pi bundle");
}
