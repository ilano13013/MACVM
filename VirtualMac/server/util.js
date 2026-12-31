import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Erreur destinée à l'utilisateur, avec un code HTTP. */
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const newId = () => crypto.randomBytes(8).toString('hex');
export const isId = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

/** Écriture atomique : une coupure ne laisse jamais un fichier tronqué. */
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** Lance un programme sans shell et renvoie sa sortie ; rejette si le code n'est pas 0. */
export function run(cmd, args, { onStdout, timeout } = {}) {
  return new Promise((resolve, reject) => {
    if (!cmd) return reject(new UserError('Programme requis introuvable (voir la page Matériel).', 503));
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { onStdout ? onStdout(d) : stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) return resolve(stdout);
      const why = stderr.trim() || (signal ? 'délai dépassé ou processus interrompu' : `code ${code}`);
      reject(Object.assign(new Error(`${path.basename(cmd)} : ${why}`), { stderr, code }));
    });
  });
}

export async function requireSpace(dir, bytes) {
  const s = await fs.promises.statfs(dir);
  const free = s.bavail * s.bsize;
  if (free < bytes + 512 * 1048576) {
    throw new UserError(`Espace disque insuffisant : ${(bytes / 1e9).toFixed(1)} Go nécessaires, ${(free / 1e9).toFixed(1)} Go libres.`, 507);
  }
}

export const removeTree = (p) => fs.promises.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
