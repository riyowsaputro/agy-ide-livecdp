[CmdletBinding()]
param(
    [string]$ConfigDir = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Resolve-CompanionRoot {
    $localRoot = Split-Path -Parent $PSScriptRoot
    $localLauncher = Join-Path $localRoot "src\launcher.cjs"
    if (Test-Path -LiteralPath $localLauncher) {
        return $localRoot
    }
    $installedRoot = Join-Path $env:LOCALAPPDATA "antigravity-ide-appearance"
    $installedLauncher = Join-Path $installedRoot "src\launcher.cjs"
    if (Test-Path -LiteralPath $installedLauncher) {
        return $installedRoot
    }
    return $null
}

function Resolve-NodeRunner {
    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    if ($null -ne $nodeCmd) {
        return @{
            Executable = $nodeCmd.Source
            UseRunAsNode = $false
        }
    }
    $ideExe = $env:AGIDE_EXE
    if ([string]::IsNullOrWhiteSpace($ideExe)) {
        $ideExe = Join-Path $env:LOCALAPPDATA "Programs\Antigravity IDE\Antigravity IDE.exe"
    }
    if (Test-Path -LiteralPath $ideExe) {
        return @{
            Executable = $ideExe
            UseRunAsNode = $true
        }
    }
    return $null
}

$companionRoot = Resolve-CompanionRoot
if ($null -eq $companionRoot) {
    Write-Output "Antigravity IDE Appearance CDP companion is not installed."
    exit 0
}

$runner = Resolve-NodeRunner
if ($null -eq $runner) {
    throw "No Node runtime available to stop CDP companion."
}

$launcherPath = Join-Path $companionRoot "src\launcher.cjs"
$prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
$hadRunAsNode = Test-Path Env:ELECTRON_RUN_AS_NODE
try {
    if ($runner.UseRunAsNode) {
        $env:ELECTRON_RUN_AS_NODE = "1"
    }
    if (-not [string]::IsNullOrWhiteSpace($ConfigDir)) {
        & $runner.Executable "$launcherPath" "--stop" "--config-dir" "$ConfigDir"
    } else {
        & $runner.Executable "$launcherPath" "--stop"
    }
} finally {
    if ($hadRunAsNode) {
        $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode
    } else {
        Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    }
}
