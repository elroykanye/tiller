use std::{
    env, fs,
    hash::{DefaultHasher, Hash, Hasher},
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
    "pi-runtime-tar-v1".hash(&mut hash);
    // Tiller's streaming copy of claude-code-pi (pi/claude-code-pi) is installed as a link from node_modules, so its
    // files are part of the bundle's identity and are archived next to node_modules.
    for name in [
        "package.json",
        "package-lock.json",
        "claude-code-pi/package.json",
        "claude-code-pi/README.md",
        "claude-code-pi/src/index.ts",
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
    let status = Command::new("npm")
        .args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"])
        .current_dir(&root)
        .status()
        .expect("npm is required to build the Pi bundle");
    assert!(
        status.success(),
        "Could not install pinned Pi build dependencies."
    );
    let stage = archive.with_extension("tmp");
    let status = Command::new("tar")
        .arg("-C")
        .arg(root)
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
        .arg(&stage)
        .arg("node_modules")
        .arg("claude-code-pi")
        .status()
        .expect("tar and gzip are required to package Pi");
    assert!(status.success(), "Could not archive the Pi runtime.");
    fs::rename(stage, archive).expect("publish Pi bundle");
}
