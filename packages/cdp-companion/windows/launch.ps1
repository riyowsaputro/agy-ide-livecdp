[CmdletBinding()]
param(
    [switch]$WatchOnly,
    [switch]$RestartIde,
    [switch]$RestartDaemon,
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
    throw "CDP companion launcher.cjs not found."
}

function Resolve-IdeExePath {
    $ideExe = $env:AGIDE_EXE
    if ([string]::IsNullOrWhiteSpace($ideExe)) {
        $ideExe = Join-Path $env:LOCALAPPDATA "Programs\Antigravity IDE\Antigravity IDE.exe"
    }
    return [System.IO.Path]::GetFullPath($ideExe)
}

function Resolve-IdeProfileDir {
    $profileDir = $env:AGIDE_PROFILE_DIR
    if ([string]::IsNullOrWhiteSpace($profileDir)) {
        $profileDir = Join-Path $env:APPDATA "Antigravity IDE"
    }
    return [System.IO.Path]::GetFullPath($profileDir)
}

function Resolve-NodeRunner {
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

    if (-not (Test-Path -LiteralPath $FallbackIdeExe)) {
        throw "Neither Node 22+ nor Antigravity IDE.exe was found (`"$FallbackIdeExe`")."
    }
    return @{
        Executable = $FallbackIdeExe
        UseRunAsNode = $true
    }
}

function Get-IdeProcessStatus {
    param([string]$IdeExePath)

    $ideBasename = [System.IO.Path]::GetFileName($IdeExePath)
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $ideBasename })
    $hasDebugPort = $false
    foreach ($p in $procs) {
        $cmdLine = ""
        if ($null -ne $p.CommandLine) {
            $cmdLine = [string]$p.CommandLine
        }
        if ($cmdLine -match '--remote-debugging-port(?:=|\s|$)') {
            $hasDebugPort = $true
            break
        }
    }
    return @{
        Running = ($procs.Count -gt 0)
        HasDebugPort = $hasDebugPort
        RunningWithoutDebugPort = ($procs.Count -gt 0 -and -not $hasDebugPort)
        Count = $procs.Count
    }
}

function Stop-IdeGracefully {
    param([string]$IdeExePath)

    $ideBasename = [System.IO.Path]::GetFileName($IdeExePath)
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $ideBasename })
    if ($procs.Count -eq 0) {
        return
    }
    foreach ($p in $procs) {
        $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
        if ($null -ne $gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero) {
            $null = $gp.CloseMainWindow()
        }
    }
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline) {
        $remaining = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $ideBasename })
        if ($remaining.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 250
    }
    $leftover = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $ideBasename })
    foreach ($p in $leftover) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

function Start-LauncherBackground {
    param(
        [hashtable]$Runner,
        [string]$LauncherPath,
        [string]$CompanionRoot,
        [string]$ModeFlag,
        [switch]$UseRestartDaemon,
        [string]$TargetConfigDir
    )

    $argList = New-Object System.Collections.Generic.List[string]
    $argList.Add("`"$LauncherPath`"")
    $argList.Add($ModeFlag)
    if ($UseRestartDaemon) {
        $argList.Add("--restart-daemon")
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetConfigDir)) {
        $argList.Add("--config-dir")
        $argList.Add("`"$TargetConfigDir`"")
    }

    $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $hadRunAsNode = Test-Path Env:ELECTRON_RUN_AS_NODE
    try {
        if ($Runner.UseRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = "1"
        }
        $proc = Start-Process -FilePath "$($Runner.Executable)" -ArgumentList ($argList -join " ") -WorkingDirectory "$CompanionRoot" -WindowStyle Hidden -PassThru
        return $proc
    } finally {
        if ($hadRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode
        } else {
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-RestartDaemonSync {
    param(
        [hashtable]$Runner,
        [string]$LauncherPath,
        [string]$TargetConfigDir
    )

    $cmdArgs = New-Object System.Collections.Generic.List[string]
    $cmdArgs.Add("$LauncherPath")
    $cmdArgs.Add("--restart-daemon")
    if (-not [string]::IsNullOrWhiteSpace($TargetConfigDir)) {
        $cmdArgs.Add("--config-dir")
        $cmdArgs.Add("$TargetConfigDir")
    }

    $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $hadRunAsNode = Test-Path Env:ELECTRON_RUN_AS_NODE
    try {
        if ($Runner.UseRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = "1"
        }
        $raw = & $Runner.Executable @cmdArgs 2>$null
        $text = ($raw | Out-String).Trim()
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            return ($text | ConvertFrom-Json)
        }
    } catch {
        return $null
    } finally {
        if ($hadRunAsNode) {
            $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode
        } else {
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        }
    }
    return $null
}

function Resolve-CompanionConfigDir {
    param([string]$OverrideDir)

    if (-not [string]::IsNullOrWhiteSpace($OverrideDir)) {
        return [System.IO.Path]::GetFullPath($OverrideDir)
    }
    if (-not [string]::IsNullOrWhiteSpace($env:AGIDE_APPEARANCE_CONFIG_DIR)) {
        return [System.IO.Path]::GetFullPath($env:AGIDE_APPEARANCE_CONFIG_DIR)
    }
    $appData = $env:APPDATA
    if ([string]::IsNullOrWhiteSpace($appData)) {
        $appData = $env:USERPROFILE
    }
    return (Join-Path $appData "antigravity-ide-appearance")
}

function Write-CompanionLog {
    param(
        [string]$TargetConfigDir,
        [string]$Message
    )

    try {
        $resolvedDir = Resolve-CompanionConfigDir -OverrideDir $TargetConfigDir
        if (-not (Test-Path -LiteralPath $resolvedDir)) {
            New-Item -ItemType Directory -Path $resolvedDir -Force | Out-Null
        }
        $logPath = Join-Path $resolvedDir "companion.log"
        $ts = [DateTime]::UtcNow.ToString("o")
        Add-Content -LiteralPath $logPath -Value "[$ts] [launch.ps1] $Message" -Encoding UTF8
    } catch {
        # Never fail launch due to logging errors
    }
}

$companionRoot = Resolve-CompanionRoot
$launcherPath = Join-Path $companionRoot "src\launcher.cjs"
$ideExe = Resolve-IdeExePath
$ideProfileDir = Resolve-IdeProfileDir
$runner = Resolve-NodeRunner -FallbackIdeExe $ideExe

if ($RestartIde) {
    Write-CompanionLog -TargetConfigDir $ConfigDir -Message "RestartIde requested (ideExe=$ideExe)"
    try {
        if (-not (Test-Path -LiteralPath $ideExe)) {
            throw "Antigravity IDE executable not found at `"$ideExe`"."
        }
        Stop-IdeGracefully -IdeExePath $ideExe
        Start-Sleep -Milliseconds 600
        Write-CompanionLog -TargetConfigDir $ConfigDir -Message "Stop-IdeGracefully completed"

        $activePortPath = Join-Path $ideProfileDir "DevToolsActivePort"
        if (Test-Path -LiteralPath $activePortPath) {
            Remove-Item -LiteralPath $activePortPath -Force -ErrorAction SilentlyContinue
            Write-CompanionLog -TargetConfigDir $ConfigDir -Message "Cleared stale DevToolsActivePort"
        }

        $restartRes = Invoke-RestartDaemonSync -Runner $runner -LauncherPath $launcherPath -TargetConfigDir $ConfigDir
        if ($null -eq $restartRes -or -not $restartRes.restarted) {
            $null = Start-LauncherBackground -Runner $runner -LauncherPath $launcherPath -CompanionRoot $companionRoot -ModeFlag "--watch" -UseRestartDaemon -TargetConfigDir $ConfigDir
        }
        Write-CompanionLog -TargetConfigDir $ConfigDir -Message "Daemon started/restarted"

        $prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
        $hadRunAsNode = Test-Path Env:ELECTRON_RUN_AS_NODE
        $prevNodeOptions = $env:NODE_OPTIONS
        $hadNodeOptions = Test-Path Env:NODE_OPTIONS
        $prevInspectResume = $env:NODE_INSPECT_RESUME_ON_START
        $hadInspectResume = Test-Path Env:NODE_INSPECT_RESUME_ON_START
        try {
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
            Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
            Remove-Item Env:NODE_INSPECT_RESUME_ON_START -ErrorAction SilentlyContinue
            $ideProc = Start-Process -FilePath "$ideExe" -ArgumentList "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0" -PassThru
            Write-CompanionLog -TargetConfigDir $ConfigDir -Message "Relaunched Antigravity IDE (PID $($ideProc.Id)) with --remote-debugging-port=0"
            Write-Output (@{
                ok = $true
                restartedIde = $true
                restartedDaemon = $true
                idePid = $ideProc.Id
            } | ConvertTo-Json -Compress)
        } finally {
            if ($hadRunAsNode) {
                $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode
            } else {
                Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
            }
            if ($hadNodeOptions) {
                $env:NODE_OPTIONS = $prevNodeOptions
            } else {
                Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
            }
            if ($hadInspectResume) {
                $env:NODE_INSPECT_RESUME_ON_START = $prevInspectResume
            } else {
                Remove-Item Env:NODE_INSPECT_RESUME_ON_START -ErrorAction SilentlyContinue
            }
        }
        exit 0
    } catch {
        Write-CompanionLog -TargetConfigDir $ConfigDir -Message "RestartIde error: $($_.Exception.Message)"
        throw
    }
}

if (-not $WatchOnly) {
    $ideStatus = Get-IdeProcessStatus -IdeExePath $ideExe
    if ($ideStatus.RunningWithoutDebugPort) {
        $warning = "Antigravity IDE.exe is already running without --remote-debugging-port. Re-run with -RestartIde to enable live CDP appearance."
        Write-Warning $warning
        $null = Start-LauncherBackground -Runner $runner -LauncherPath $launcherPath -CompanionRoot $companionRoot -ModeFlag "--watch" -UseRestartDaemon:$RestartDaemon -TargetConfigDir $ConfigDir
        Write-Output (@{
            ok = $true
            ideRunningWithoutDebugPort = $true
            launched = $false
            warning = $warning
        } | ConvertTo-Json -Compress)
        exit 0
    }
}

$modeFlag = "--launch"
if ($WatchOnly) {
    $modeFlag = "--watch"
}

$proc = Start-LauncherBackground -Runner $runner -LauncherPath $launcherPath -CompanionRoot $companionRoot -ModeFlag $modeFlag -UseRestartDaemon:$RestartDaemon -TargetConfigDir $ConfigDir
Write-Output "Started Antigravity IDE Appearance CDP companion (PID $($proc.Id), mode $modeFlag)."
