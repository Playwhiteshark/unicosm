[CmdletBinding()]
param(
    [ValidateSet('Menu', 'Start', 'Stop', 'Status')]
    [string]$Action = 'Menu'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$RuntimeRoot = Join-Path $ProjectRoot '.local\companion-windows'
$LogRoot = Join-Path $RuntimeRoot 'logs'
$StatePath = Join-Path $RuntimeRoot 'companion.json'
$CompanionScript = Join-Path $ProjectRoot 'dist\chatgpt\device-companion.js'

function Read-CompanionState {
    if (-not (Test-Path -LiteralPath $StatePath -PathType Leaf)) {
        return $null
    }

    try {
        return Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
    }
    catch {
        return $null
    }
}

function Get-OwnedCompanionProcess {
    $state = Read-CompanionState
    if ($null -eq $state -or $null -eq $state.PSObject.Properties['pid']) {
        return $null
    }

    $processId = 0
    if (-not [int]::TryParse([string]$state.pid, [ref]$processId) -or $processId -le 0) {
        return $null
    }

    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
    if ($null -eq $process -or $process.Name -ne 'node.exe') {
        return $null
    }

    $expected = $CompanionScript.ToLowerInvariant()
    $commandLine = ([string]$process.CommandLine).ToLowerInvariant().Replace('/', '\')
    if (-not $commandLine.Contains($expected.ToLowerInvariant().Replace('/', '\'))) {
        return $null
    }

    return $process
}

function Show-CompanionStatus {
    $process = Get-OwnedCompanionProcess
    if ($null -eq $process) {
        Write-Host 'UCL Study Connector companion: stopped'
        return $false
    }

    Write-Host "UCL Study Connector companion: running (PID $($process.ProcessId))"
    return $true
}

function Start-Companion {
    if (Show-CompanionStatus) {
        return
    }

    $node = Get-Command 'node.exe' -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $CompanionScript -PathType Leaf)) {
        Write-Host 'Compiled runtime is missing; building it now...'
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) {
            throw 'The connector build failed.'
        }
    }

    New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdoutPath = Join-Path $LogRoot "$stamp.stdout.log"
    $stderrPath = Join-Path $LogRoot "$stamp.stderr.log"
    $process = Start-Process -FilePath $node.Source `
        -ArgumentList @(('"{0}"' -f $CompanionScript)) `
        -WorkingDirectory $ProjectRoot `
        -RedirectStandardOutput $stdoutPath `
        -RedirectStandardError $stderrPath `
        -WindowStyle Hidden `
        -PassThru

    Start-Sleep -Seconds 2
    $process.Refresh()
    if ($process.HasExited) {
        $safeTail = Get-Content -LiteralPath $stderrPath -Tail 8 -ErrorAction SilentlyContinue
        if ($safeTail) { $safeTail | Write-Host }
        throw 'The companion exited during startup. Check the companion logs for the sanitized error.'
    }

    [pscustomobject]@{
        pid = $process.Id
        startedAt = (Get-Date).ToUniversalTime().ToString('o')
    } | ConvertTo-Json | Set-Content -LiteralPath $StatePath -Encoding UTF8

    Write-Host "UCL Study Connector companion started (PID $($process.Id))."
}

function Stop-Companion {
    $process = Get-OwnedCompanionProcess
    if ($null -eq $process) {
        Write-Host 'UCL Study Connector companion is already stopped.'
        return
    }

    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    & $taskkill /PID ([string]$process.ProcessId) /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw 'Windows could not stop the verified companion process tree.'
    }
    Write-Host 'UCL Study Connector companion stopped.'
}

function Show-Menu {
    while ($true) {
        Write-Host ''
        Show-CompanionStatus | Out-Null
        Write-Host '[1] Start'
        Write-Host '[2] Stop'
        Write-Host '[3] Status'
        Write-Host '[Q] Close'
        $choice = Read-Host 'Choose an action'
        switch ($choice.ToUpperInvariant()) {
            '1' { Start-Companion }
            '2' { Stop-Companion }
            '3' { Show-CompanionStatus | Out-Null }
            'Q' { return }
            default { Write-Host 'Choose 1, 2, 3, or Q.' }
        }
    }
}

switch ($Action) {
    'Start' { Start-Companion }
    'Stop' { Stop-Companion }
    'Status' { Show-CompanionStatus | Out-Null }
    default { Show-Menu }
}
