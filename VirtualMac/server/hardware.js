import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir, findUefi, hostLimits, isWindows, rootDir, tools } from './config.js';
import { Qmp } from './qmp.js';
import { readJson, run } from './util.js';

const ACCELS = { win32: ['whpx'], linux: ['kvm'], darwin: ['hvf'] };
const LABELS = { whpx: 'WHPX (Windows Hypervisor Platform)', kvm: 'KVM', hvf: 'Hypervisor.framework', tcg: 'TCG (émulation logicielle)' };

/** Démarre réellement une machine vide : plus fiable que d'interpréter les réglages du système. */
async function probeAccel(qemu, accel) {
  const child = spawn(qemu, ['-no-user-config', '-nodefaults', '-machine', 'q35', '-accel', accel,
    '-m', '64', '-display', 'none', '-qmp', 'stdio'], { windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1000); });
  const exited = new Promise((r) => { child.on('error', (e) => { stderr += e.message; r(); }); child.on('close', r); });
  const timer = setTimeout(() => { stderr += 'délai dépassé'; child.kill('SIGKILL'); }, 20000);
  try {
    const qmp = new Qmp(child.stdout, child.stdin);
    await qmp.ready;
    const { running } = await qmp.execute('query-status');
    await qmp.execute('quit').catch(() => {});
    await exited;
    return { ok: running, detail: '' };
  } catch {
    await exited;
    return { ok: false, detail: stderr.trim() || 'échec sans message' };
  } finally { clearTimeout(timer); }
}

/** Réutilise l'audit PowerShell du dépôt (lecture seule) pour les informations propres à Windows. */
async function windowsAudit() {
  const script = path.join(rootDir, '..', 'Macintosh', 'Audit-Macintosh.ps1');
  if (!isWindows || !fs.existsSync(script)) return null;
  const report = path.join(dataDir, 'audit-report.json');
  try {
    await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-ReportPath', report], { timeout: 90000 });
    return readJson(report, null)?.Data ?? null;
  } catch (e) { console.warn(`Audit Windows indisponible : ${e.message}`); return null; }
}

function appleHost(audit) {
  if (process.platform === 'darwin') return true;
  if (audit) return audit.Machine?.Manufacturer ? /^Apple/i.test(audit.Machine.Manufacturer) : null;
  try { return /^Apple/i.test(fs.readFileSync('/sys/class/dmi/id/sys_vendor', 'utf8')); } catch { return null; }
}

/** Constats lisibles, déduits uniquement des mesures. Fonction pure, donc testable. */
export function findings(h) {
  const out = [];
  const add = (level, topic, text) => out.push({ level, topic, text });

  if (!h.qemu.version) add('bloquant', 'QEMU', 'QEMU est introuvable : aucune machine virtuelle ne peut démarrer. Lancez Install-VirtualMac.ps1.');
  else add('ok', 'QEMU', `Version ${h.qemu.version}.`);

  if (h.qemu.version) {
    if (h.accel.selected && h.accel.selected !== 'tcg') {
      add('ok', 'Accélération', `${LABELS[h.accel.selected]} fonctionne : test de démarrage réussi.`);
    } else {
      const f = h.accel.failed[0];
      let why = f ? `${LABELS[f.accel]} a échoué : ${f.detail}.` : 'Aucun accélérateur connu pour ce système.';
      if (h.arch !== 'x64') why = `Le processeur (${h.arch}) n'est pas x86-64 : un invité x86-64 ne peut pas être accéléré.`;
      else if (h.platform === 'win32') {
        const wf = h.audit?.Features?.HypervisorPlatform;
        if (h.audit?.Machine?.HypervisorPresent === false && h.audit?.Cpu?.FirmwareVirtualization === false) why += ' VT-x/AMD-V est désactivé dans le BIOS/UEFI.';
        if (wf && wf !== 'Activé') why += ` La fonctionnalité Windows « Plateforme de l'hyperviseur Windows » est : ${wf}.`;
      }
      add('attention', 'Accélération', `${why} Les machines fonctionnent quand même, en émulation logicielle, mais très lentement.`);
    }
    if (h.uefi) add('ok', 'UEFI', 'Micrologiciel trouvé : démarrage BIOS ou UEFI au choix.');
    else add('attention', 'UEFI', 'Micrologiciel UEFI introuvable dans QEMU : seul le démarrage BIOS est proposé.');
  }

  if (h.websockify) add('ok', 'Affichage', 'websockify et noVNC sont prêts.');
  else add('bloquant', 'Affichage', 'websockify est introuvable : l\'écran des machines ne peut pas être affiché. Lancez Install-VirtualMac.ps1.');

  const gb = Math.round(h.memoryMB / 1024);
  if (h.memoryMB < 7500) add('attention', 'Mémoire', `${gb} Go : réservez les machines à des Linux légers (1 à 2 Go).`);
  else add('ok', 'Mémoire', `${gb} Go.`);
  if (h.freeDiskGB < 30) add('attention', 'Disque', `${h.freeDiskGB} Go libres : c'est peu pour des machines et leurs sauvegardes.`);
  else add('ok', 'Disque', `${h.freeDiskGB} Go libres.`);

  add('attention', 'Graphismes', 'Affichage 2D calculé par le processeur : pas d\'accélération 3D dans les machines, quel que soit l\'hôte Windows.');

  if (h.apple === true) add('attention', 'macOS local', 'Ordinateur Apple : la licence y prévoit la virtualisation de macOS. VirtualMac ne fournit cependant ni chargeur ni clé pour le démarrer dans QEMU sous Windows ; passez par la page Mac.');
  else if (h.apple === false) add('incompatible', 'macOS local', 'Cet ordinateur n\'est pas de marque Apple : la licence de macOS interdit de l\'y installer, même dans une machine virtuelle. Utilisez la page Mac pour afficher un macOS exécuté sur un vrai Mac.');
  else add('attention', 'macOS local', 'Fabricant illisible. La licence de macOS ne l\'autorise que sur un ordinateur de marque Apple ; sinon, utilisez la page Mac.');

  if (!h.ssh) add('attention', 'Module Mac', 'Client OpenSSH introuvable : la connexion à un Mac est indisponible.');
  else add('ok', 'Module Mac', 'Client OpenSSH présent.');
  return out;
}

let cached;
export function getHardware(refresh = false) {
  if (!cached || refresh) {
    cached = detect();
    cached.catch(() => { cached = undefined; });
  }
  return cached;
}

async function detect() {
  const qemu = tools.qemu(), python = tools.python();
  const [audit, version, websockify] = await Promise.all([
    windowsAudit(),
    qemu ? run(qemu, ['--version'], { timeout: 20000 }).then((s) => s.match(/version (\S+)/)?.[1] ?? null, () => null) : null,
    python ? run(python, ['-c', 'import websockify'], { timeout: 30000 }).then(() => true, () => false) : false,
  ]);
  const accel = { selected: null, failed: [] };
  if (version) {
    if (process.arch === 'x64') {
      for (const a of ACCELS[process.platform] ?? []) {
        const r = await probeAccel(qemu, a);
        if (r.ok) { accel.selected = a; break; }
        accel.failed.push({ accel: a, detail: r.detail });
      }
    }
    accel.selected ??= 'tcg';
    accel.label = LABELS[accel.selected];
  }
  const disk = await fs.promises.statfs(dataDir);
  const h = {
    platform: process.platform,
    os: audit?.Windows?.Edition ? `${audit.Windows.Edition} (build ${audit.Windows.Build})` : `${os.type()} ${os.release()}`,
    arch: process.arch,
    cpu: os.cpus()[0]?.model.trim() ?? 'inconnu',
    memoryMB: hostLimits().totalMemoryMB,
    freeDiskGB: Math.floor(disk.bavail * disk.bsize / 1e9),
    gpus: audit?.Gpus?.map((g) => g.Name) ?? [],
    limits: hostLimits(),
    qemu: { path: qemu, version }, accel, uefi: !!findUefi(), websockify, ssh: !!tools.ssh(),
    apple: appleHost(audit), audit,
  };
  h.findings = findings(h);
  delete h.audit;
  return h;
}
