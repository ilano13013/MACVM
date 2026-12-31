<#
.SYNOPSIS
  Installe ce dont VirtualMac a besoin sur ce PC Windows, en demandant votre accord à chaque étape.
.DESCRIPTION
  1. Analyse le PC (lecture seule).
  2. Propose d'installer, avec winget : Node.js LTS, Python 3.13 et QEMU.
  3. Installe les composants du projet dans son propre dossier (node_modules, .venv).
  4. Propose d'activer « Plateforme de l'hyperviseur Windows » (droits administrateur, redémarrage).
  Rien n'est installé ni activé sans une réponse « o » de votre part.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$qemuDir = Join-Path $env:ProgramFiles 'qemu'

function Confirm-Step([string]$Question) { (Read-Host "$Question [o/N]") -match '^(o|oui)$' }

function Update-Path {
    $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) | Where-Object { $_ }) -join ';'
}

function Test-Node {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $false }
    $v = & node --version
    [int]($v -replace '^v(\d+).*', '$1') -ge 22
}

function Get-Python {
    # Le « python.exe » du Microsoft Store n'est qu'un raccourci : on vérifie qu'il s'exécute vraiment.
    foreach ($c in @(@('py', '-3'), @('python'))) {
        if (-not (Get-Command $c[0] -ErrorAction SilentlyContinue)) { continue }
        $rest = @($c | Select-Object -Skip 1)
        try { $exe = & $c[0] @rest -c 'import sys; print(sys.executable if sys.version_info >= (3, 9) else str())' 2>$null } catch { $exe = $null }
        if ($LASTEXITCODE -eq 0 -and $exe) { return $exe }
    }
    $null
}

function Test-Qemu { (Get-Command qemu-system-x86_64.exe -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $qemuDir 'qemu-system-x86_64.exe')) }

function Install-Package([string]$Label, [string]$Id, [scriptblock]$Test) {
    if (& $Test) { Write-Host "[OK] $Label est déjà installé." -ForegroundColor Green; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "$Label est absent et winget est introuvable. Installez « App Installer » depuis le Microsoft Store, ou installez $Label vous-même, puis relancez ce script."
    }
    if (-not (Confirm-Step "Installer $Label (paquet winget $Id) ?")) { throw "$Label est nécessaire. Installation interrompue à votre demande." }
    & winget install --exact --id $Id --source winget
    Update-Path
    if (-not (& $Test)) { throw "$Label n'est toujours pas détecté. Fermez cette fenêtre, rouvrez-en une et relancez ce script." }
    Write-Host "[OK] $Label installé." -ForegroundColor Green
}

function Invoke-Checked([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Échec : $Exe $($Arguments -join ' ') (code $LASTEXITCODE)" }
}

if ($MyInvocation.InvocationName -eq '.') { return }
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Ce script est destiné à Windows.' }

$audit = Join-Path $root '..\Macintosh\Audit-Macintosh.ps1'
if (Test-Path $audit) {
    New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
    & $audit -ReportPath (Join-Path $root 'data\audit-report.json')
    Write-Host "`nLes lignes « Licence » et « AVX2 » ci-dessus ne concernent que macOS, pas Linux ni Windows.`n"
}

Install-Package 'Node.js 22 ou plus récent' 'OpenJS.NodeJS.LTS' { Test-Node }
Install-Package 'Python 3.9 ou plus récent' 'Python.Python.3.13' { Get-Python }
Install-Package 'QEMU' 'SoftwareFreedomConservancy.QEMU' { Test-Qemu }

if (-not (Confirm-Step "Télécharger les composants du projet (npm, websockify) dans $root ?")) { throw 'Installation interrompue à votre demande.' }
Push-Location $root
try {
    Invoke-Checked 'npm.cmd' @('ci')
    Invoke-Checked 'npm.cmd' @('run', 'build')
    $venvPython = Join-Path $root '.venv\Scripts\python.exe'
    if (-not (Test-Path $venvPython)) { Invoke-Checked (Get-Python) @('-m', 'venv', '.venv') }
    Invoke-Checked $venvPython @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt')
} finally { Pop-Location }

$feature = Get-CimInstance Win32_OptionalFeature -Filter "Name='HypervisorPlatform'" -ErrorAction SilentlyContinue
if ($feature -and $feature.InstallState -eq 1) {
    Write-Host '[OK] Plateforme de l''hyperviseur Windows activée.' -ForegroundColor Green
} else {
    Write-Host "`nLa « Plateforme de l'hyperviseur Windows » accélère fortement les machines virtuelles."
    Write-Host 'Son activation demande les droits administrateur et un redémarrage. Elle est réversible.'
    Write-Host 'Si votre PC utilise BitLocker, notez d''abord votre clé de récupération.'
    if (Confirm-Step 'L''activer maintenant ?') {
        $p = Start-Process dism.exe -Verb RunAs -Wait -PassThru -ArgumentList '/online /Enable-Feature /FeatureName:HypervisorPlatform /All /NoRestart'
        if ($p.ExitCode -in 0, 3010) { Write-Host 'Activée. Redémarrez Windows avant d''utiliser VirtualMac.' -ForegroundColor Yellow }
        else { Write-Warning "Activation refusée par Windows (code $($p.ExitCode)). VirtualMac fonctionnera sans accélération." }
    }
}
Write-Host "`nInstallation terminée. Lancez VirtualMac avec Start-VirtualMac.cmd." -ForegroundColor Green
