[CmdletBinding()]
param(
    [switch]$PurgeConfig,
    [string]$ConfigDir = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$stopScript = Join-Path $PSScriptRoot "stop.ps1"
if (Test-Path -LiteralPath $stopScript) {
    try {
        if (-not [string]::IsNullOrWhiteSpace($ConfigDir)) {
            & $stopScript -ConfigDir $ConfigDir | Out-Null
        } else {
            & $stopScript | Out-Null
        }
    } catch {
        # Companion may already be stopped
    }
}

$installDir = Join-Path $env:LOCALAPPDATA "antigravity-ide-appearance"
if (Test-Path -LiteralPath $installDir) {
    Remove-Item -LiteralPath $installDir -Recurse -Force
    Write-Output "Removed install directory `"$installDir`"."
}

$shortcutPath = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Antigravity IDE (Appearance).lnk"
if (Test-Path -LiteralPath $shortcutPath) {
    Remove-Item -LiteralPath $shortcutPath -Force
    Write-Output "Removed Start Menu shortcut `"$shortcutPath`"."
}

$resolvedConfigDir = $ConfigDir
if ([string]::IsNullOrWhiteSpace($resolvedConfigDir)) {
    if (-not [string]::IsNullOrWhiteSpace($env:AGIDE_APPEARANCE_CONFIG_DIR)) {
        $resolvedConfigDir = $env:AGIDE_APPEARANCE_CONFIG_DIR
    } else {
        $resolvedConfigDir = Join-Path $env:APPDATA "antigravity-ide-appearance"
    }
}

if ($PurgeConfig) {
    if (Test-Path -LiteralPath $resolvedConfigDir) {
        Remove-Item -LiteralPath $resolvedConfigDir -Recurse -Force
        Write-Output "Purged configuration directory `"$resolvedConfigDir`"."
    }
} else {
    Write-Output "Preserved configuration directory `"$resolvedConfigDir`"."
}
