<#
.SYNOPSIS
  Installe VirtualMac SANS droits administrateur, dans votre dossier utilisateur.
.DESCRIPTION
  N'écrit rien dans Program Files et ne demande jamais de mot de passe administrateur.
  Node.js, Python et QEMU sont installés par Scoop (https://scoop.sh) sous %USERPROFILE%\scoop.
  Seule l'accélération WHPX reste indisponible par cette voie : elle exige l'administrateur
  (voir la fin). Sans elle, les machines fonctionnent, mais lentement.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

function Confirm-Step([string]$Question) { (Read-Host "$Question [o/N]") -match '^(o|oui)$' }
function Update-Path {
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $shims = Join-Path $env:USERPROFILE 'scoop\shims'
    $env:Path = (@($shims, $user, $env:Path) | Where-Object { $_ }) -join ';'
}
function Invoke-Checked([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Échec : $Exe $($Arguments -join ' ') (code $LASTEXITCODE)" }
}

if ($MyInvocation.InvocationName -eq '.') { return }
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Ce script est destiné à Windows.' }

# Un processus déjà administrateur casserait l'installation de Scoop, prévue pour un compte normal.
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($admin) { throw 'Cette fenêtre est administrateur. Fermez-la et relancez ce script dans une fenêtre normale (c''est tout l''intérêt de cette voie).' }

Update-Path
if (-not (Get-Command scoop -ErrorAction SilentlyContinue)) {
    Write-Host 'Scoop installe Node.js, Python et QEMU dans votre dossier utilisateur, sans administrateur.'
    Write-Host 'Il va être téléchargé depuis https://get.scoop.sh (site officiel de Scoop).'
    if (-not (Confirm-Step 'Installer Scoop ?')) { throw 'Scoop est nécessaire pour cette voie. Installation interrompue.' }
    # ExecutionPolicy au niveau utilisateur seulement : aucun réglage de la machine n'est touché.
    # Sans effet si une stratégie de groupe l'impose déjà : le script tourne de toute façon en Bypass.
    try { Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction Stop }
    catch { Write-Host 'Stratégie d''exécution gérée par votre organisation : on continue sans la modifier.' -ForegroundColor Yellow }
    Invoke-Expression (Invoke-RestMethod -Uri 'https://get.scoop.sh')
    Update-Path
    if (-not (Get-Command scoop -ErrorAction SilentlyContinue)) { throw 'Scoop est introuvable après installation. Fermez la fenêtre, rouvrez-en une et relancez ce script.' }
}
Write-Host '[OK] Scoop est disponible.' -ForegroundColor Green

Invoke-Checked 'scoop' @('install', 'nodejs-lts', 'python', 'qemu')
Update-Path
foreach ($t in @(@('node', 'Node.js'), @('python', 'Python'), @('qemu-system-x86_64', 'QEMU'))) {
    if (-not (Get-Command $t[0] -ErrorAction SilentlyContinue)) { throw "$($t[1]) est introuvable après installation. Fermez la fenêtre, rouvrez-en une et relancez ce script." }
    Write-Host "[OK] $($t[1]) installé." -ForegroundColor Green
}

if (-not (Confirm-Step "Télécharger les composants du projet (npm, websockify) dans $root ?")) { throw 'Installation interrompue à votre demande.' }
Push-Location $root
try {
    Invoke-Checked 'npm.cmd' @('ci')
    Invoke-Checked 'npm.cmd' @('run', 'build')
    $venvPython = Join-Path $root '.venv\Scripts\python.exe'
    if (-not (Test-Path $venvPython)) { Invoke-Checked 'python' @('-m', 'venv', '.venv') }
    Invoke-Checked $venvPython @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt')
} finally { Pop-Location }

Write-Host "`nInstallation terminée, sans administrateur." -ForegroundColor Green
Write-Host 'Lancez VirtualMac avec Start-VirtualMac.cmd.'
Write-Host "`nL'accélération WHPX n'a pas été activée : elle exige l'administrateur." -ForegroundColor Yellow
Write-Host 'Les machines fonctionneront en émulation logicielle (lentes). Pour les accélérer, demandez'
Write-Host 'cette commande unique à une personne administratrice, puis redémarrez Windows :'
Write-Host '  dism /online /Enable-Feature /FeatureName:HypervisorPlatform /All' -ForegroundColor Cyan
