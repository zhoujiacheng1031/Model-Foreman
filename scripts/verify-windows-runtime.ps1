param([string]$Installer, [string]$Output = 'output/windows-runtime')
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Run only on a disposable GitHub Windows runner.' }
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Windows is required.' }
if (Get-Process -Name 'Model Foreman' -ErrorAction SilentlyContinue) { throw 'An existing Foreman process must not be interrupted.' }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if (!$Installer) { $Installer = "release/Model-Foreman-Setup-$version-x64.exe" }
$Installer = (Resolve-Path $Installer).Path
$payload = Get-Content "release/Model-Foreman-$version-windows-verification.json" -Raw | ConvertFrom-Json
if ((Get-FileHash $Installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $payload.artifact.sha256) { throw 'Installer hash differs from its verified payload report.' }
$Output = [IO.Path]::GetFullPath($Output)
[IO.Directory]::CreateDirectory($Output) | Out-Null
$root = Join-Path $env:RUNNER_TEMP ('foreman-windows-acceptance-' + [guid]::NewGuid())
$installation = Join-Path $root 'Foreman 安装 验收'
$workspace = Join-Path $root 'workspace'
$acceptanceProfile = Join-Path $root 'profile'
foreach ($path in @($root, $workspace, $acceptanceProfile)) { [IO.Directory]::CreateDirectory($path) | Out-Null }
$script:ownedProcess = $null
$stage = 'install'
$results = [ordered]@{status = 'running'; version = $version; sourceCommit = $payload.sourceCommit; acceptanceScriptCommit = $env:GITHUB_SHA; installerSha256 = $payload.artifact.sha256; platform = 'windows'; architecture = 'x64'; remoteWrites = 0; modelPrompts = 0; normalExitCodes = @()}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class ForemanWindowCapture {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
  [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr process, out uint code);
}
'@

function Save-Report {
  [IO.File]::WriteAllText((Join-Path $Output 'verification.json'), ($results | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
}
function Wait-Until([scriptblock]$Check, [int]$Seconds = 60) {
  $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
  do {
    $value = & $Check
    if ($value) { return $value }
    if ($script:ownedProcess -and $script:ownedProcess.HasExited) { throw "Application exited during $stage, code $($script:ownedProcess.ExitCode)" }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Timed out during $stage"
}
function Start-Foreman {
  $executable = Join-Path $installation 'Model Foreman.exe'
  $script:ownedProcess = Start-Process -FilePath $executable -WorkingDirectory $workspace -ArgumentList @("--user-data-dir=$acceptanceProfile", '--force-renderer-accessibility', '--enable-features=UiaProvider', '--enable-logging=file', "--log-file=$(Join-Path $Output 'electron.log')") -RedirectStandardOutput (Join-Path $Output "$stage.stdout.log") -RedirectStandardError (Join-Path $Output "$stage.stderr.log") -PassThru
  $script:ownedHandle = $script:ownedProcess.Handle
  $window = Wait-Until {
    $script:ownedProcess.Refresh()
    if ($script:ownedProcess.MainWindowHandle -ne [IntPtr]::Zero) { return [Windows.Automation.AutomationElement]::FromHandle($script:ownedProcess.MainWindowHandle) }
  }
  return $window
}
function Find-Control($Window, [string]$Name, [bool]$Enabled = $false) {
  $results.waitingFor = $Name
  return Wait-Until {
    $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $Name)
    $element = $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($element -and (!$Enabled -or $element.Current.IsEnabled)) { return $element }
  }
}
function Capture-Window([string]$Name) {
  $rect = New-Object ForemanWindowCapture+Rect
  if (![ForemanWindowCapture]::GetWindowRect($script:ownedProcess.MainWindowHandle, [ref]$rect)) { throw 'Missing application window bounds' }
  $width = $rect.Right - $rect.Left; $height = $rect.Bottom - $rect.Top
  if ($width -lt 800 -or $height -lt 600) { throw 'Application window size is invalid' }
  $bitmap = New-Object Drawing.Bitmap($width, $height)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $dc = $graphics.GetHdc()
    try { $captured = [ForemanWindowCapture]::PrintWindow($script:ownedProcess.MainWindowHandle, $dc, 2) } finally { $graphics.ReleaseHdc($dc) }
    if (!$captured) { throw 'Unable to capture the native application window' }
    $colors = New-Object 'Collections.Generic.HashSet[int]'
    for ($x=20; $x -lt $width-20; $x+=17) { for ($y=20; $y -lt $height-20; $y+=17) { [void]$colors.Add($bitmap.GetPixel($x,$y).ToArgb()) } }
    $bitmap.Save((Join-Path $Output "$Name.png"), [Drawing.Imaging.ImageFormat]::Png)
    if ($colors.Count -lt 12) { throw 'Application screenshot is blank or unavailable on this runner' }
    return @{width=$width; height=$height; sampledColors=$colors.Count}
  } finally { $graphics.Dispose(); $bitmap.Dispose() }
}
function Close-Foreman {
  if (!$script:ownedProcess.CloseMainWindow()) { throw 'Normal application close was refused' }
  if (!$script:ownedProcess.WaitForExit(20000)) { throw 'Application did not exit normally' }
  $code = [uint32]0
  if (![ForemanWindowCapture]::GetExitCodeProcess($script:ownedHandle, [ref]$code)) { throw 'Cannot read native application exit code' }
  if ($code -ne 0) { throw "Application exited with $code" }
  $results.normalExitCodes = @($results.normalExitCodes) + @($code)
  $script:ownedProcess = $null
}

try {
  # NSIS /D must be last and unquoted, including paths with spaces. See nsis.sourceforge.io/Docs/Chapter3.html.
  $installerProcess = Start-Process -FilePath $Installer -ArgumentList @('/S', '/currentuser', "/D=$installation") -PassThru
  if (!$installerProcess.WaitForExit(120000) -or $installerProcess.ExitCode -ne 0) { throw 'Silent installation failed or timed out' }
  if (!(Test-Path (Join-Path $installation 'Model Foreman.exe'))) { throw 'Installation did not honor the requested Unicode path' }
  $results.installation = 'passed-in-path-with-spaces-and-unicode'
  $stage = 'first-launch'; $window = Start-Foreman
  $stage = 'first-launch-onboarding'
  [void](Find-Control $window '先连接你的 AI 客户端')
  $skip = Find-Control $window '稍后配置' $true
  $results.onboarding = Capture-Window 'first-launch'
  $stage = 'skip-and-persist'
  $skip.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  [void](Find-Control $window '新对话')
  $results.workspace = Capture-Window 'workspace'
  Close-Foreman
  $stage = 'relaunch'; $window = Start-Foreman
  [void](Find-Control $window '新对话')
  $results.relaunch = Capture-Window 'relaunch'
  $results.onboardingPersistence = 'passed'
  Close-Foreman
  $stage = 'uninstall'
  $uninstaller = Get-ChildItem $installation -Filter '*Uninstall*.exe' | Select-Object -First 1
  if (!$uninstaller) { throw 'Missing uninstaller' }
  $uninstall = Start-Process -FilePath $uninstaller.FullName -ArgumentList @('/S', "_?=$installation") -PassThru
  if (!$uninstall.WaitForExit(120000) -or $uninstall.ExitCode -ne 0) { throw 'Uninstall failed or timed out' }
  if (Test-Path (Join-Path $installation 'Model Foreman.exe')) { throw 'Application payload remains after uninstall' }
  $results.uninstall = 'passed'; $results.status = 'passed'; $results.completedAt = [DateTime]::UtcNow.ToString('o')
  Save-Report
} catch {
  $results.status = 'failed'; $results.stage = $stage; $results.error = $_.Exception.Message
  try {
    $script:ownedProcess.Refresh()
    $results.process = @{ id=$script:ownedProcess.Id; exited=$script:ownedProcess.HasExited; windowTitle=$script:ownedProcess.MainWindowTitle; windowHandle=$script:ownedProcess.MainWindowHandle.ToInt64() }
    if ($script:ownedProcess.MainWindowHandle -ne [IntPtr]::Zero) {
      try { $results.failureCapture = Capture-Window 'failure' } catch { $results.captureError = $_.Exception.Message }
      $diagnosticWindow = [Windows.Automation.AutomationElement]::FromHandle($script:ownedProcess.MainWindowHandle)
      $controls = $diagnosticWindow.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
      $results.controls = @($controls | Select-Object -First 250 | ForEach-Object { @{ name=$_.Current.Name; type=$_.Current.ControlType.ProgrammaticName; enabled=$_.Current.IsEnabled } })
    }
  } catch { $results.diagnosticError = $_.Exception.Message }
  Save-Report; throw
} finally {
  if ($script:ownedProcess -and !$script:ownedProcess.HasExited) { & taskkill.exe /PID $script:ownedProcess.Id /T /F | Out-Null }
  if ($results.status -eq 'passed') { Remove-Item -Recurse -Force $root }
}
