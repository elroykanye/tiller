param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string]$Evidence
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing

$scratch = Join-Path $env:RUNNER_TEMP 'tiller-desktop-live'
New-Item -ItemType Directory -Force $scratch, $Evidence | Out-Null
$env:WORKBENCH_RUNTIME = Join-Path $scratch 'profile'
$env:APPDATA = Join-Path $scratch 'appdata'
$env:LOCALAPPDATA = Join-Path $scratch 'localappdata'
$env:PI_CODING_AGENT_DIR = Join-Path $scratch 'pi'
New-Item -ItemType Directory -Force $env:APPDATA, $env:LOCALAPPDATA, $env:PI_CODING_AGENT_DIR | Out-Null

function Find-NamedElement($window, [string]$name) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $name)
    return $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}

function Save-Evidence($window, [string]$name) {
    $items = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition)
    $lines = foreach ($item in $items) {
        try { '{0}: {1}' -f $item.Current.ControlType.ProgrammaticName, $item.Current.Name } catch { }
    }
    $lines | Set-Content -Encoding utf8 (Join-Path $Evidence "$name.txt")
    $bounds = $window.Current.BoundingRectangle
    $width = [int]$bounds.Width
    $height = [int]$bounds.Height
    if ($width -le 0 -or $height -le 0) { throw 'The Tiller window has no visible area.' }
    $bitmap = [System.Drawing.Bitmap]::new($width, $height)
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try { $graphics.CopyFromScreen([int]$bounds.Left, [int]$bounds.Top, 0, 0, $bitmap.Size) }
        finally { $graphics.Dispose() }
        $bitmap.Save((Join-Path $Evidence "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bitmap.Dispose() }
}

$process = Start-Process -FilePath $Executable -PassThru
$window = $null
try {
    $deadline = [DateTime]::UtcNow.AddMinutes(4)
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "Tiller exited before its window was ready ($($process.ExitCode))." }
        if ($process.MainWindowHandle -ne [IntPtr]::Zero) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
            if ($window) {
                $settings = Find-NamedElement $window 'Settings (Ctrl ,)'
                if ($settings) { break }
            }
        }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $settings) { throw 'The desktop did not show its Settings control.' }
    Save-Evidence $window 'home'
    $invoke = $settings.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    if (-not $invoke) { throw 'Settings was visible but did not expose an invoke action.' }
    $invoke.Invoke()
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $dialog = Find-NamedElement $window 'Settings'
        if ($dialog) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $dialog) { throw 'Settings did not open after activating its control.' }
    Save-Evidence $window 'settings'
    'The packaged desktop opened and its Settings control opened Settings.' |
        Set-Content -Encoding utf8 (Join-Path $Evidence 'result.txt')
} catch {
    if ($window) { try { Save-Evidence $window 'failure' } catch { } }
    throw
} finally {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($process.Id)" |
        Where-Object { $_.CommandLine -match '--local-service' })
    if (-not $process.HasExited) { [void]$process.CloseMainWindow(); $process.WaitForExit(5000) | Out-Null }
    if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
    foreach ($child in $children) { Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue }
}
