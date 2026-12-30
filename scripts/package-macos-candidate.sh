#!/bin/bash
# Package a previously built desktop for hosted verification. This does not publish it.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
binary=${1:?Pass the built Tiller executable}
output=${2:?Pass an empty output directory}
test -f "$binary"
mkdir -p "$output"
test -z "$(ls -A "$output")" || { echo 'Candidate output directory must be empty.' >&2; exit 1; }
version=$(python3 -c 'import sys,tomllib; print(tomllib.load(open(sys.argv[1],"rb"))["workspace"]["package"]["version"])' "$repo/Cargo.toml")
app="$output/Tiller.app"
mkdir -p "$app/Contents/MacOS"
cp "$binary" "$app/Contents/MacOS/tiller"
chmod 755 "$app/Contents/MacOS/tiller"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>tiller</string>
  <key>CFBundleIdentifier</key><string>org.tiller.desktop</string>
  <key>CFBundleName</key><string>Tiller</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
codesign --force --deep --sign - "$app"
codesign --verify --strict --verbose=2 "$app"
ditto -c -k --sequesterRsrc --keepParent "$app" "$output/Tiller-macos-candidate.zip"
(
  cd "$output"
  shasum -a 256 Tiller-macos-candidate.zip > SHA256SUMS
  printf 'source=%s\nversion=%s\narchitecture=%s\nsigning=ad-hoc\n' \
    "$(git -C "$repo" rev-parse HEAD)" "$version" "$(uname -m)" > SOURCE.txt
)
