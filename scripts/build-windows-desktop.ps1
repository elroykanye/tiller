param(
    [string]$TargetDirectory = $env:CARGO_TARGET_DIR,
    [switch]$Tauri
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not $TargetDirectory) { $TargetDirectory = Join-Path $repo 'target' }
$TargetDirectory = [System.IO.Path]::GetFullPath($TargetDirectory)
$previous = $env:TILLER_WINDOWS_WRITER_ADDON
Push-Location $repo
try {
    cargo build --locked --release -p tiller-windows-writer-addon --target-dir $TargetDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the Windows session writer.' }
    $env:TILLER_WINDOWS_WRITER_ADDON = Join-Path $TargetDirectory 'release/tiller_windows_writer_addon.dll'
    $desktopArgs = @('build', '--locked', '--release', '-p', 'tiller-desktop', '--target-dir', $TargetDirectory)
    if ($Tauri) { $desktopArgs += @('--no-default-features', '--features', 'tauri-desktop') }
    & cargo @desktopArgs
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the Tiller desktop.' }
} finally {
    $env:TILLER_WINDOWS_WRITER_ADDON = $previous
    Pop-Location
}
