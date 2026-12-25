#!/usr/bin/env python3
"""Verify the exact npm inputs for the hosted modular-only Pi proof."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
pi = root / "crates/desktop/pi"
patch_dir = pi / "patches"
manifest = json.loads((patch_dir / "pi-turn-owner-1.4.0-modular.manifest.json").read_text())
patch = (patch_dir / "pi-turn-owner-1.4.0-modular.patch").read_bytes()
lock = json.loads((pi / "package-lock.json").read_text())
declared = json.loads((pi / "package.json").read_text())
names = {"pi-coding-agent", "pi-agent-core", "pi-ai"}
expected_files = {
    "pi-coding-agent/dist/core/agent-session.js",
    "pi-coding-agent/dist/modes/rpc/rpc-mode.js",
    "pi-coding-agent/dist/core/extensions/loader.js",
    "pi-coding-agent/dist/core/extensions/runner.js",
    "pi-coding-agent/dist/core/model-runtime.js",
    "pi-agent-core/dist/agent.js",
    "pi-agent-core/dist/agent-loop.js",
    "pi-ai/dist/api/lazy.js",
}

def require(condition, message):
    if not condition:
        raise SystemExit(message)

require(set(manifest["packages"]) == names, "Unexpected package set")
require(set(manifest["preimage_sha256"]) == expected_files, "Unexpected patch target set")
require(declared["dependencies"]["@earendil-works/pi-coding-agent"] == "1.4.0", "Pi pin changed")
require(declared["dependencies"]["@earendil-works/pi-ai"] == "1.4.0", "Pi AI pin changed")
for name in names:
    package = pi / "node_modules" / "@earendil-works" / name
    installed = json.loads((package / "package.json").read_text())
    locked = lock["packages"][f"node_modules/@earendil-works/{name}"]
    expected = manifest["packages"][name]
    require(expected["version"] == "1.4.0", f"Unexpected declared version: {name}")
    require(installed["name"] == f"@earendil-works/{name}" and installed["version"] == "1.4.0", f"Unexpected installed package: {name}")
    require(locked["version"] == "1.4.0" and locked["integrity"] == expected["integrity"], f"Lock mismatch: {name}")
for name, expected in manifest["preimage_sha256"].items():
    path = pi / "node_modules" / "@earendil-works" / name
    require(path.is_file() and not path.is_symlink(), f"Missing or linked patch target: {name}")
    require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, f"Source mismatch: {name}")
require(hashlib.sha256(patch).hexdigest() == manifest["patch_sha256"], "Patch digest mismatch")
headers = [line for line in patch.decode().splitlines() if line.startswith(("--- ", "+++ "))]
expected_headers = []
for name in manifest["preimage_sha256"]:
    prefix = f"node_modules/@earendil-works/{name}"
    expected_headers.extend([f"--- a/{prefix}", f"+++ b/{prefix}"])
require(headers == expected_headers, "Unexpected patch headers")
print("Verified pinned modular Pi sources and patch for the hosted proof")
