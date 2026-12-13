# EnergyHub Agent installer - run elevated (as Administrator).
# Creates the "EnergyHub Agent" Scheduled Task:
#   trigger  : AtStartup (boots with Windows, before logon)
#   account  : SYSTEM, highest privileges (typeperf counters require it)
#   restart  : up to 999 times, 1 minute apart, if the process dies
#   limit    : none (runs until stopped/uninstalled)
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads BOM-less
# UTF-8 as ANSI and accented characters corrupt string literals.
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as Administrator to install the agent.'
}

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$configPath = Join-Path $dir 'agent.config.json'
if (-not (Test-Path $configPath)) {
    throw "agent.config.json not found in $dir - run first: node agent.mjs --setup"
}
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'node.exe not found in PATH - install Node.js 22+ and try again.'
}

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$dir\launcher.vbs`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName 'EnergyHub Agent' -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Description 'EnergyHub Windows Agent - PC energy telemetry to the EnergyHub panel (starts at boot).' -Force | Out-Null
Start-ScheduledTask -TaskName 'EnergyHub Agent'

Write-Host 'EnergyHub Agent installed and started.'
Write-Host 'Trigger: Windows startup (SYSTEM), restarts on failure.'
Write-Host "Logs: $dir\agent.log"
