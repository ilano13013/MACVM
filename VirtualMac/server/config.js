import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const isWindows = process.platform === 'win32';
export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = path.resolve(process.env.VIRTUALMAC_DATA || path.join(rootDir, 'data'));
export const port = Number(process.env.VIRTUALMAC_PORT || 8006);

export const dirs = {
  vms: path.join(dataDir, 'vms'),
  images: path.join(dataDir, 'images'),
  backups: path.join(dataDir, 'backups'),
};
export function ensureDirs() {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
}

/** Cherche un exécutable dans les dossiers donnés, puis dans le PATH. */
export function findExecutable(name, extraDirs = []) {
  const file = isWindows ? `${name}.exe` : name;
  const candidates = [...extraDirs, ...(process.env.PATH || '').split(path.delimiter)];
  for (const dir of candidates) {
    if (!dir) continue;
    const full = path.join(dir, file);
    try { if (fs.statSync(full).isFile()) return full; } catch { /* absent */ }
  }
  return null;
}

const qemuDirs = [process.env.VIRTUALMAC_QEMU_DIR];
if (isWindows) {
  qemuDirs.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'qemu'));
}

// Recalculé à chaque appel : QEMU peut être installé pendant que l'application tourne.
export const tools = {
  qemu: () => findExecutable('qemu-system-x86_64', qemuDirs),
  qemuImg: () => findExecutable('qemu-img', qemuDirs),
  ssh: () => findExecutable('ssh', isWindows
    ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH')] : []),
  python: () => {
    const venv = path.join(rootDir, '.venv', isWindows ? 'Scripts\\python.exe' : 'bin/python');
    if (process.env.VIRTUALMAC_PYTHON) return process.env.VIRTUALMAC_PYTHON;
    return fs.existsSync(venv) ? venv : null;
  },
};

/** Micrologiciel UEFI : le code et les variables doivent provenir de la même compilation. */
export function findUefi() {
  const qemu = tools.qemu();
  const bases = [
    qemu && path.join(path.dirname(qemu), 'share'),
    qemu && path.join(path.dirname(qemu), '..', 'share', 'qemu'),
    '/usr/share/OVMF',
  ].filter(Boolean);
  const pairs = [
    ['edk2-x86_64-code.fd', 'edk2-i386-vars.fd'],
    ['OVMF_CODE_4M.fd', 'OVMF_VARS_4M.fd'],
  ];
  for (const b of bases) for (const [c, v] of pairs) {
    const code = path.join(b, c), vars = path.join(b, v);
    if (fs.existsSync(code) && fs.existsSync(vars)) return { code, vars };
  }
  return null;
}

export const hostLimits = () => ({
  cpus: os.availableParallelism(),
  totalMemoryMB: Math.floor(os.totalmem() / 1048576),
  // On laisse toujours 2 Go au système hôte.
  maxVmMemoryMB: Math.max(512, Math.floor(os.totalmem() / 1048576) - 2048),
});
