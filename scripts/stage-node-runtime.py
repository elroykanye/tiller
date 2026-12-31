#!/usr/bin/env python3
"""Stage a pinned official Node runtime for a non-Linux desktop build.

The caller must supply its own private npm staging directory. Only the Node
executable and its license are copied; no archive paths are extracted directly.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tarfile
import tempfile
import urllib.parse
import urllib.request
import zipfile

VERSION = "24.21.0"
# From https://nodejs.org/dist/v24.21.0/SHASUMS256.txt.
ARCHIVES = {
    ("darwin", "arm64"): ("tar.gz", "bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057"),
    ("darwin", "x64"): ("tar.gz", "1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097"),
    ("win", "arm64"): ("zip", "8779b1bde1d39f8d420e3b57aa657b39891af434d3de44a919044cec06785921"),
    ("win", "x64"): ("zip", "158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541"),
}
MAX_ARCHIVE = 150 * 1024 * 1024
MAX_BINARY = 200 * 1024 * 1024
MAX_LICENSE = 4 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


def copy_bounded(source, target, limit):
    total = 0
    digest = hashlib.sha256()
    while chunk := source.read(1024 * 1024):
        total += len(chunk)
        if total > limit:
            raise ValueError("Node archive member is too large")
        digest.update(chunk)
        target.write(chunk)
    if not total:
        raise ValueError("Node archive member is empty")
    return digest.hexdigest()


def stage_node(stage, platform, arch):
    ext, expected = ARCHIVES[(platform, arch)]
    stage = Path(stage)
    if stage.is_symlink() or (hasattr(stage, "is_junction") and stage.is_junction()) or not stage.is_dir():
        raise ValueError("Choose an existing private staging directory")
    modules = stage / "node_modules"
    if modules.is_symlink() or (hasattr(modules, "is_junction") and modules.is_junction()) or not modules.is_dir():
        raise ValueError("The staging directory must contain a real node_modules directory")
    package = modules / f"node-{platform}-{arch}"
    if package.exists() or package.is_symlink():
        raise FileExistsError("The staged Node package already exists")
    filename = f"node-v{VERSION}-{platform}-{arch}.{ext}"
    url = f"https://nodejs.org/dist/v{VERSION}/{filename}"
    archive_root = f"node-v{VERSION}-{platform}-{arch}"
    binary_in_archive = f"{archive_root}/{'node.exe' if platform == 'win' else 'bin/node'}"
    license_in_archive = f"{archive_root}/LICENSE"
    with tempfile.TemporaryDirectory(prefix=".node-download-", dir=stage) as temp:
        archive = Path(temp) / filename
        digest = hashlib.sha256()
        total = 0
        with urllib.request.build_opener(NoRedirect()).open(url, timeout=60) as response, archive.open("xb") as target:
            parsed = urllib.parse.urlparse(response.geturl())
            if parsed.scheme != "https" or parsed.hostname != "nodejs.org":
                raise ValueError("Node download redirected outside nodejs.org")
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_ARCHIVE:
                    raise ValueError("Node archive is too large")
                digest.update(chunk)
                target.write(chunk)
        if digest.hexdigest() != expected:
            raise ValueError("Node archive checksum does not match the pinned release")
        try:
            package.mkdir(mode=0o700)
            (package / "bin").mkdir(mode=0o700)
            binary = package / "bin" / ("node.exe" if platform == "win" else "node")
            license_path = package / "LICENSE"
            if ext == "zip":
                with zipfile.ZipFile(archive) as source:
                    members = source.infolist()
                    for wanted, destination, limit in ((binary_in_archive, binary, MAX_BINARY), (license_in_archive, license_path, MAX_LICENSE)):
                        matches = [item for item in members if item.filename == wanted]
                        if len(matches) != 1 or matches[0].is_dir() or matches[0].file_size > limit:
                            raise ValueError(f"Invalid Node archive member: {wanted}")
                        with source.open(matches[0]) as member, destination.open("xb") as target:
                            copy_bounded(member, target, limit)
            else:
                with tarfile.open(archive, "r:gz") as source:
                    members = source.getmembers()
                    for wanted, destination, limit in ((binary_in_archive, binary, MAX_BINARY), (license_in_archive, license_path, MAX_LICENSE)):
                        matches = [item for item in members if item.name == wanted]
                        if len(matches) != 1 or not matches[0].isfile() or matches[0].size > limit:
                            raise ValueError(f"Invalid Node archive member: {wanted}")
                        member = source.extractfile(matches[0])
                        if member is None:
                            raise ValueError(f"Cannot read Node archive member: {wanted}")
                        with member, destination.open("xb") as target:
                            copy_bounded(member, target, limit)
            if platform == "darwin":
                binary.chmod(0o700)
            with binary.open("rb") as stream:
                binary_hash = hashlib.file_digest(stream, "sha256").hexdigest()
            return {"version": VERSION, "platform": platform, "arch": arch, "archive_sha256": expected, "binary_sha256": binary_hash, "binary": str(binary)}
        except Exception:
            # The private stage belongs to the caller and must be discarded on failure.
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", required=True)
    parser.add_argument("--platform", choices=["darwin", "win"], required=True)
    parser.add_argument("--arch", choices=["arm64", "x64"], required=True)
    args = parser.parse_args()
    print(json.dumps(stage_node(args.stage, args.platform, args.arch)))


if __name__ == "__main__":
    main()
