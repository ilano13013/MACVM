<#
.SYNOPSIS
  Audit en LECTURE SEULE de la compatibilité du PC avec une VM macOS.
.DESCRIPTION
  Ne modifie aucun réglage Windows, n'exige pas les droits administrateur et
  n'envoie rien sur le réseau. Seul fichier écrit : audit-report.json (à côté du script).
  Ni numéro de série, ni nom d'utilisateur, ni nom de machine ne sont relevés.
#>
[CmdletBinding()]
param([string]$ReportPath)

function Get-Cim([string]$Class, [string]$Namespace = 'root\cimv2', [string]$Filter) {
    $p = @{ ClassName = $Class; Namespace = $Namespace; ErrorAction = 'Stop' }
    if ($Filter) { $p.Filter = $Filter }
    # $null = information illisible, à ne pas confondre avec « absent »
    try { Get-CimInstance @p } catch { Write-Verbose "$Class : $_"; $null }
}

function Get-CpuFlag([int]$Id) {
    try {
        if (-not ('MacAudit.K32' -as [type])) {
            Add-Type -Namespace MacAudit -Name K32 -ErrorAction Stop -MemberDefinition `
                '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint f);'
        }
        [MacAudit.K32]::IsProcessorFeaturePresent($Id)
    } catch { $null }
}

function Get-GpuList {
    $root = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
    $vram = @{}
    # Win32_VideoController.AdapterRAM plafonne à 4 Go : la vraie valeur est dans le registre.
    foreach ($k in (Get-ChildItem $root -ErrorAction SilentlyContinue)) {
        $v = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
        if ($v.DriverDesc -and $v.'HardwareInformation.qwMemorySize') {
            $vram[$v.DriverDesc] = [math]::Round($v.'HardwareInformation.qwMemorySize' / 1GB, 1)
        }
    }
    foreach ($g in (Get-Cim Win32_VideoController)) {
        [pscustomobject]@{ Name = $g.Name; Driver = $g.DriverVersion; VramGB = $vram[$g.Name] }
    }
}

function Get-FeatureState([string]$Name) {
    $f = Get-Cim Win32_OptionalFeature -Filter "Name='$Name'"
    if (-not $f) { return 'Inconnu' }
    switch ([int]$f.InstallState) { 1 { 'Activé' } 2 { 'Désactivé' } 3 { 'Absent' } default { 'Inconnu' } }
}

function Get-AuditData {
    $cpu = Get-Cim Win32_Processor | Select-Object -First 1
    $os  = Get-Cim Win32_OperatingSystem
    $cs  = Get-Cim Win32_ComputerSystem
    $dg  = Get-Cim Win32_DeviceGuard 'root\Microsoft\Windows\DeviceGuard'
    $arch = switch ([int]$cpu.Architecture) { 0 { 'x86' } 9 { 'x64' } 12 { 'ARM64' } default { 'Inconnue' } }
    if (-not $cpu) { $arch = 'Inconnue' }
    [pscustomobject]@{
        Date = (Get-Date).ToString('s')
        Machine = [pscustomobject]@{
            Manufacturer = $cs.Manufacturer; Model = $cs.Model
            HypervisorPresent = $cs.HypervisorPresent
        }
        Windows = [pscustomobject]@{ Edition = $os.Caption; Build = [int]$os.BuildNumber }
        Cpu = [pscustomobject]@{
            Name = $cpu.Name; Vendor = $cpu.Manufacturer; Architecture = $arch
            Cores = $cpu.NumberOfCores; Threads = $cpu.NumberOfLogicalProcessors
            Sse41 = Get-CpuFlag 37; Avx2 = Get-CpuFlag 40
            FirmwareVirtualization = $cpu.VirtualizationFirmwareEnabled
            Slat = $cpu.SecondLevelAddressTranslationExtensions
        }
        Memory = [pscustomobject]@{
            TotalGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
            FreeGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
        }
        Gpus = @(Get-GpuList)
        VulkanLoader = Test-Path "$env:SystemRoot\System32\vulkan-1.dll"
        Volumes = @(Get-Cim Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_ } | ForEach-Object {
            [pscustomobject]@{ Drive = $_.DeviceID; FileSystem = $_.FileSystem
                SizeGB = [math]::Round($_.Size / 1GB); FreeGB = [math]::Round($_.FreeSpace / 1GB) } })
        PhysicalDisks = @(Get-Cim MSFT_PhysicalDisk 'root\Microsoft\Windows\Storage' | Where-Object { $_ } | ForEach-Object {
            $t = switch ([int]$_.MediaType) { 3 { 'HDD' } 4 { 'SSD' } default { 'Inconnu' } }
            [pscustomobject]@{ Name = $_.FriendlyName; Type = $t } })
        Features = [pscustomobject]@{
            HyperV = Get-FeatureState 'Microsoft-Hyper-V-All'
            HypervisorPlatform = Get-FeatureState 'HypervisorPlatform'
            VirtualMachinePlatform = Get-FeatureState 'VirtualMachinePlatform'
            Wsl = Get-FeatureState 'Microsoft-Windows-Subsystem-Linux'
        }
        # 2 = VBS active ; service 2 = intégrité de la mémoire (HVCI). Simple constat.
        VbsRunning = if ($dg) { $dg.VirtualizationBasedSecurityStatus -eq 2 } else { $null }
        MemoryIntegrity = if ($dg) { @($dg.SecurityServicesRunning) -contains 2 } else { $null }
        QemuInstalled = [bool](Get-Command qemu-system-x86_64.exe -ErrorAction SilentlyContinue) -or
            (Test-Path "$env:ProgramFiles\qemu\qemu-system-x86_64.exe")
    }
}

function Get-AuditFinding($D) {
    function F($Level, $Topic, $Text) { [pscustomobject]@{ Level = $Level; Topic = $Topic; Text = $Text } }

    if (-not $D.Machine.Manufacturer) {
        F 'INCONNU' 'Licence' 'Fabricant illisible : vérifiez vous-même s''il s''agit d''un ordinateur Apple.'
    } elseif ($D.Machine.Manufacturer -match '^Apple') {
        F 'OK' 'Licence' 'Ordinateur de marque Apple : la virtualisation de macOS est prévue par la licence, sous conditions.'
    } else {
        F 'BLOQUANT' 'Licence' 'Ordinateur non Apple : la licence de macOS interdit d''y installer ou exécuter macOS, même en VM.'
    }

    switch ($D.Cpu.Architecture) {
        'x64'   { F 'OK' 'Architecture' 'x64 : compatible avec macOS Intel (macOS 26 au maximum).' }
        'Inconnue' { F 'INCONNU' 'Architecture' 'Architecture illisible.' }
        default { F 'BLOQUANT' 'Architecture' "$($D.Cpu.Architecture) : pas de virtualisation matérielle possible pour macOS Intel." }
    }

    # Sous un hyperviseur actif, Windows signale souvent VT-x/SLAT à False alors qu'ils fonctionnent.
    if ($D.Machine.HypervisorPresent) { F 'OK' 'Virtualisation' 'Un hyperviseur est déjà actif : VT-x/AMD-V fonctionne.' }
    elseif ($null -eq $D.Cpu.FirmwareVirtualization) { F 'INCONNU' 'Virtualisation' 'État VT-x/AMD-V illisible.' }
    elseif (-not $D.Cpu.FirmwareVirtualization) { F 'BLOQUANT' 'Virtualisation' 'VT-x/AMD-V désactivé : à activer dans le BIOS/UEFI.' }
    elseif ($D.Cpu.Slat -eq $false) { F 'BLOQUANT' 'Virtualisation' 'Processeur sans SLAT (EPT/NPT).' }
    else { F 'OK' 'Virtualisation' 'VT-x/AMD-V et SLAT disponibles.' }

    if ($null -eq $D.Cpu.Avx2) { F 'INCONNU' 'AVX2' 'Présence d''AVX2 illisible.' }
    elseif ($D.Cpu.Avx2) { F 'OK' 'AVX2' 'AVX2 présent (requis à partir de macOS 13).' }
    else { F 'BLOQUANT' 'AVX2' 'AVX2 absent : macOS 13 et ultérieurs exclus.' }

    if ($D.Cpu.Vendor -match 'AMD') { F 'ATTENTION' 'CPU AMD' 'Aucun Mac n''utilise un CPU AMD : un modèle de CPU Intel devra être présenté à la VM.' }

    if (-not $D.Windows.Build) { F 'INCONNU' 'Windows' 'Version de Windows illisible.' }
    elseif ($D.Windows.Build -lt 19041) { F 'BLOQUANT' 'Windows' 'QEMU/WHPX est testé à partir de Windows 10 2004 (build 19041).' }
    elseif ($D.Windows.Build -lt 22000) { F 'ATTENTION' 'Windows' 'Windows 10 : limitations WHPX connues ; Windows 11 préférable.' }
    else { F 'OK' 'Windows' 'Windows 11 : version adaptée à WHPX.' }

    if ($D.Features.HypervisorPlatform -eq 'Activé') { F 'OK' 'WHPX' 'Plateforme de l''hyperviseur Windows activée.' }
    else { F 'ATTENTION' 'WHPX' "Plateforme de l'hyperviseur Windows : $($D.Features.HypervisorPlatform). Son activation demanderait votre accord et un redémarrage." }

    $ram = $D.Memory.TotalGB
    if (-not $ram) { F 'INCONNU' 'RAM' 'Quantité de RAM illisible.' }
    elseif ($ram -lt 7.5) { F 'BLOQUANT' 'RAM' "$ram Go : insuffisant (repère : 16 Go)." }
    elseif ($ram -lt 15) { F 'ATTENTION' 'RAM' "$ram Go : juste, la VM et Windows seront à l'étroit (repère : 16 Go)." }
    else { F 'OK' 'RAM' "$ram Go." }

    $best = @($D.Volumes | Where-Object { $_.FileSystem -in 'NTFS', 'ReFS' } | Sort-Object FreeGB -Descending)[0]
    if (-not $best) { F 'INCONNU' 'Disque' 'Aucun volume NTFS/ReFS lu.' }
    elseif ($best.FreeGB -lt 80) { F 'BLOQUANT' 'Disque' "$($best.Drive) $($best.FreeGB) Go libres : insuffisant (repère : 150 Go avec une sauvegarde)." }
    elseif ($best.FreeGB -lt 150) { F 'ATTENTION' 'Disque' "$($best.Drive) $($best.FreeGB) Go libres : VM possible, peu de place pour les sauvegardes." }
    else { F 'OK' 'Disque' "$($best.Drive) $($best.FreeGB) Go libres." }
    if ($D.PhysicalDisks.Count -and -not ($D.PhysicalDisks | Where-Object { $_.Type -eq 'SSD' })) {
        F 'ATTENTION' 'Disque' 'Aucun SSD détecté : macOS serait très lent.'
    }

    F 'ATTENTION' 'Graphismes' 'QEMU standard n''offre pas d''accélération Metal à macOS sous Windows : affichage calculé par le CPU.'
}

# Permet aux tests de charger les fonctions sans lancer l'audit.
if ($MyInvocation.InvocationName -eq '.') { return }

if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
    Write-Error 'Ce script doit être lancé sur le PC Windows à auditer.'; exit 2
}
if (-not $ReportPath) { $ReportPath = Join-Path $PSScriptRoot 'audit-report.json' }

Write-Host "`nAudit en lecture seule en cours...`n"
$data = Get-AuditData
$findings = @(Get-AuditFinding $data)

Write-Host "PC      : $($data.Machine.Manufacturer) $($data.Machine.Model)"
Write-Host "CPU     : $($data.Cpu.Name) ($($data.Cpu.Architecture), $($data.Cpu.Cores) coeurs / $($data.Cpu.Threads) threads)"
Write-Host "RAM     : $($data.Memory.TotalGB) Go (libre : $($data.Memory.FreeGB) Go)"
foreach ($g in $data.Gpus) { Write-Host "GPU     : $($g.Name) ($($g.VramGB) Go)" }
foreach ($v in $data.Volumes) { Write-Host "Disque  : $($v.Drive) $($v.FileSystem) $($v.FreeGB) Go libres sur $($v.SizeGB) Go" }
Write-Host "Windows : $($data.Windows.Edition) build $($data.Windows.Build)"
Write-Host "Hyper-V : $($data.Features.HyperV) | WHPX : $($data.Features.HypervisorPlatform) | VMP : $($data.Features.VirtualMachinePlatform) | WSL : $($data.Features.Wsl)`n"

$colors = @{ OK = 'Green'; ATTENTION = 'Yellow'; BLOQUANT = 'Red'; INCONNU = 'Magenta' }
foreach ($f in $findings) { Write-Host ("[{0,-9}] {1} : {2}" -f $f.Level, $f.Topic, $f.Text) -ForegroundColor $colors[$f.Level] }

[pscustomobject]@{ Data = $data; Findings = $findings } | ConvertTo-Json -Depth 6 | Set-Content -Path $ReportPath -Encoding UTF8
Write-Host "`nRapport : $ReportPath"
