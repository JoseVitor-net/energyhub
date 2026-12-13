# EnergyHub Agent uninstaller - run elevated. Removes the Scheduled Task only;
# config/logs/spool in this folder are kept.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 ANSI decoding).
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as Administrator.'
}

Stop-ScheduledTask -TaskName 'EnergyHub Agent' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'EnergyHub Agent' -Confirm:$false
Write-Host 'Scheduled Task removed. The agent will no longer start at boot.'
