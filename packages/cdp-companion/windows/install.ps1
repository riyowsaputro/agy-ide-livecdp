[CmdletBinding()]
param(
    [string]$IdeExe = "",
    [switch]$SkipShortcut,
    [switch]$RestartDaemon
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Resolve-IdeExecutable {
    param([string]$OverridePath)

    if (-not [string]::IsNullOrWhiteSpace($OverridePath)) {
        return [System.IO.Path]::GetFullPath($OverridePath)
    }
    if (-not [string]::IsNullOrWhiteSpace($env:AGIDE_EXE)) {
        return [System.IO.Path]::GetFullPath($env:AGIDE_EXE)
    }
    return (Join-Path $env:LOCALAPPDATA "Programs\Antigravity IDE\Antigravity IDE.exe")
}

function Find-ElectronFuseOffset {
    param(
        [string]$ExecutablePath,
        [byte[]]$SentinelBytes
    )

    $chunkSize = 8 * 1024 * 1024
    $overlap = $SentinelBytes.Length + 16
    $buffer = New-Object byte[] ($chunkSize + $overlap)
    $encoding = [System.Text.Encoding]::GetEncoding('ISO-8859-1')
    $sentinelStr = $encoding.GetString($SentinelBytes)
    $stream = [System.IO.File]::OpenRead($ExecutablePath)
    try {
        $carryCount = 0
        $fileOffset = [long]0
        while ($true) {
            $bytesRead = $stream.Read($buffer, $carryCount, $chunkSize)
            if ($bytesRead -le 0) {
                break
            }
            $totalAvailable = $carryCount + $bytesRead
            $chunkText = $encoding.GetString($buffer, 0, $totalAvailable)
            $idx = $chunkText.IndexOf($sentinelStr, [System.StringComparison]::Ordinal)
            if ($idx -ge 0 -and ($idx + $SentinelBytes.Length + 12) -le $totalAvailable) {
                $fuseBase = $idx + $SentinelBytes.Length
                $fuseSlice = New-Object byte[] 12
                [Array]::Copy($buffer, $fuseBase, $fuseSlice, 0, 12)
                return @{
                    Offset = ($fileOffset - $carryCount + $idx)
                    FuseBytes = $fuseSlice
                }
            }
            $fileOffset += $bytesRead
            if ($totalAvailable -ge $overlap) {
                [Array]::Copy($buffer, $totalAvailable - $overlap, $buffer, 0, $overlap)
                $carryCount = $overlap
            } else {
                $carryCount = $totalAvailable
            }
        }
    } finally {
        $stream.Dispose()
    }
    return $null
}

$resolvedIdeExe = Resolve-IdeExecutable -OverridePath $IdeExe
if (-not (Test-Path -LiteralPath $resolvedIdeExe)) {
    throw "Antigravity IDE executable not found at `"$resolvedIdeExe`"."
}

$sentinelText = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
$sentinelBytes = [System.Text.Encoding]::ASCII.GetBytes($sentinelText)
$fuseInfo = Find-ElectronFuseOffset -ExecutablePath $resolvedIdeExe -SentinelBytes $sentinelBytes
if ($null -eq $fuseInfo) {
    throw "Electron fuse sentinel not found in `"$resolvedIdeExe`"."
}

$fuseBytes = $fuseInfo.FuseBytes
$runAsNodeByte = [int]$fuseBytes[2]
$inspectArgsByte = [int]$fuseBytes[5]
if ($runAsNodeByte -ne 49 -or $inspectArgsByte -ne 49) {
    throw "Required Electron fuses disabled in `"$resolvedIdeExe`" (RunAsNode=$runAsNodeByte, EnableNodeCliInspectArguments=$inspectArgsByte; expected 49)."
}

function Resolve-NodeRunnerForInstall {
    param([string]$FallbackIdeExe)

    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    if ($null -ne $nodeCmd) {
        try {
            $verRaw = & $nodeCmd.Source "-p" "process.versions.node.split('.')[0]" 2>$null
            $major = 0
            if ([int]::TryParse(($verRaw | Out-String).Trim(), [ref]$major) -and $major -ge 22) {
                return @{
                    Executable = $nodeCmd.Source
                    UseRunAsNode = $false
                }
            }
        } catch {
            # Fall back to Antigravity IDE embedded Node runtime
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($FallbackIdeExe) -and (Test-Path -LiteralPath $FallbackIdeExe)) {
        return @{
            Executable = $FallbackIdeExe
            UseRunAsNode = $true
        }
    }
    return $null
}

function Stop-RunningCompanion {
    param(
        [string]$LauncherPath,
        [hashtable]$Runner
    )

    if ([string]::IsNullOrWhiteSpace($LauncherPath) -or -not (Test-Path -LiteralPath $LauncherPath)) {
        return
    }
    if ($null -eq $Runner) {
        return
    }
    $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $hadRunAsNode = Test-Path Env:ELECTRON_RUN_AS_NODE
    try {
        if ($Runner.UseRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = "1"
        }
        $null = & $Runner.Executable "$LauncherPath" "--stop" 2>$null
        Start-Sleep -Milliseconds 300
    } catch {
        # Ignore if companion was not running
    } finally {
        if ($hadRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode
        } else {
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        }
    }
}

$sourceRoot = Split-Path -Parent $PSScriptRoot
$installDir = Join-Path $env:LOCALAPPDATA "antigravity-ide-appearance"
$runner = Resolve-NodeRunnerForInstall -FallbackIdeExe $resolvedIdeExe

$normalizedSource = [System.IO.Path]::GetFullPath($sourceRoot).TrimEnd('\').ToLowerInvariant()
$normalizedInstall = [System.IO.Path]::GetFullPath($installDir).TrimEnd('\').ToLowerInvariant()

if ($normalizedSource -ne $normalizedInstall) {
    $installedLauncher = Join-Path $installDir "src\launcher.cjs"
    $sourceLauncher = Join-Path $sourceRoot "src\launcher.cjs"
    if (Test-Path -LiteralPath $installedLauncher) {
        Stop-RunningCompanion -LauncherPath $installedLauncher -Runner $runner
    } elseif (Test-Path -LiteralPath $sourceLauncher) {
        Stop-RunningCompanion -LauncherPath $sourceLauncher -Runner $runner
    }

    if (-not (Test-Path -LiteralPath $installDir)) {
        New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    }
    Copy-Item -LiteralPath (Join-Path $sourceRoot "package.json") -Destination (Join-Path $installDir "package.json") -Force
    $srcTarget = Join-Path $installDir "src"
    if (Test-Path -LiteralPath $srcTarget) {
        Remove-Item -LiteralPath $srcTarget -Recurse -Force
    }
    Copy-Item -LiteralPath (Join-Path $sourceRoot "src") -Destination $srcTarget -Recurse -Force

    $winTarget = Join-Path $installDir "windows"
    if (Test-Path -LiteralPath $winTarget) {
        Remove-Item -LiteralPath $winTarget -Recurse -Force
    }
    Copy-Item -LiteralPath (Join-Path $sourceRoot "windows") -Destination $winTarget -Recurse -Force
}

if ($RestartDaemon) {
    $installedLaunchScript = Join-Path $installDir "windows\launch.ps1"
    if (Test-Path -LiteralPath $installedLaunchScript) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$installedLaunchScript" -WatchOnly -RestartDaemon
    }
}

$shortcutPath = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Antigravity IDE (Appearance).lnk"
if (-not $SkipShortcut) {
    $shortcutDir = Split-Path -Parent $shortcutPath
    if (-not (Test-Path -LiteralPath $shortcutDir)) {
        New-Item -ItemType Directory -Path $shortcutDir -Force | Out-Null
    }
    $launchScript = Join-Path $installDir "windows\launch.ps1"
    $wshShell = New-Object -ComObject WScript.Shell
    $shortcut = $wshShell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = "powershell.exe"
    $shortcut.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launchScript`""
    $shortcut.WorkingDirectory = $installDir
    $shortcut.IconLocation = "$resolvedIdeExe,0"
    $shortcut.Description = "Launch Antigravity IDE with Appearance CDP Companion"
    $shortcut.Save()
}

Write-Output "Installed Antigravity IDE Appearance CDP companion to `"$installDir`"."
if (-not $SkipShortcut) {
    Write-Output "Created Start Menu shortcut `"$shortcutPath`"."
}
