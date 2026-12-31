import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir, tools } from './config.js';
import { UserError, newId, readJson, run, sleep, writeJson } from './util.js';

const HOST = /^(?!-)[A-Za-z0-9.:_-]{1,253}$/, USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/, VM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const portOk = (p) => Number.isInteger(p) && p > 0 && p < 65536;

export function validateRemote(input) {
  const r = {
    name: String(input.name ?? '').trim(), host: String(input.host ?? '').trim(), user: String(input.user ?? '').trim(),
    sshPort: input.sshPort ?? 22, target: String(input.target || '127.0.0.1').trim(), vncPort: input.vncPort ?? 5900,
    tartVm: String(input.tartVm ?? '').trim(),
  };
  if (!r.name || r.name.length > 60) throw new UserError('Nom : entre 1 et 60 caractères.');
  if (!HOST.test(r.host)) throw new UserError('Adresse du Mac invalide.');
  if (!USER.test(r.user)) throw new UserError('Nom d\'utilisateur du Mac invalide.');
  if (!HOST.test(r.target)) throw new UserError('Adresse de la machine macOS invalide.');
  if (!portOk(r.sshPort) || !portOk(r.vncPort)) throw new UserError('Numéro de port invalide.');
  if (r.tartVm && !VM.test(r.tartVm)) throw new UserError('Nom de machine Tart invalide.');
  return r;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const canConnect = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1').on('connect', () => { s.destroy(); resolve(true); }).on('error', () => resolve(false));
});

function explain(stderr) {
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION/i.test(stderr)) return 'L\'identité SSH du Mac n\'est pas encore approuvée, ou a changé. Connectez-vous une fois avec ssh dans un terminal pour la vérifier.';
  if (/Permission denied/i.test(stderr)) return 'Le Mac refuse la clé SSH. Ajoutez votre clé publique à ~/.ssh/authorized_keys sur le Mac.';
  if (/timed out|refused|No route|Could not resolve/i.test(stderr)) return `Mac injoignable. Vérifiez l'adresse et que « Session à distance » est activée. (${stderr.trim()})`;
  return stderr.trim() || 'Connexion SSH impossible.';
}

/**
 * macOS exécuté sur un ordinateur Apple, affiché à travers un tunnel SSH.
 * Le flux VNC n'est jamais exposé en clair sur le réseau, et aucun mot de passe n'est enregistré.
 */
export class RemoteManager {
  #file = path.join(dataDir, 'remotes.json'); #items; #live = new Map(); #bridge;

  constructor(bridge) { this.#bridge = bridge; this.#items = readJson(this.#file, []); }

  list() {
    return this.#items.map((r) => ({ ...r, state: this.#live.get(r.id)?.state ?? 'disconnected', error: this.#live.get(r.id)?.error ?? null }));
  }
  get(id) {
    const r = this.#items.find((x) => x.id === id);
    if (!r) throw new UserError('Mac introuvable.', 404);
    return r;
  }
  add(input) {
    const r = { id: newId(), ...validateRemote(input) };
    this.#items.push(r);
    writeJson(this.#file, this.#items);
    return r;
  }
  update(id, input) {
    const r = this.get(id);
    const next = validateRemote(input);
    this.disconnect(id);
    Object.assign(r, next);
    writeJson(this.#file, this.#items);
    return r;
  }
  remove(id) {
    this.get(id);
    this.disconnect(id);
    this.#items = this.#items.filter((x) => x.id !== id);
    writeJson(this.#file, this.#items);
  }

  #sshArgs(r, extra) {
    const custom = process.env.VIRTUALMAC_SSH_CONFIG;
    return [...(custom ? ['-F', custom] : []), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3', '-p', String(r.sshPort), ...extra, '-l', r.user, '--', r.host];
  }

  async #exec(r, command, timeout = 30000) {
    const ssh = tools.ssh();
    if (!ssh) throw new UserError('Client OpenSSH introuvable.', 503);
    // Homebrew n'est pas dans le PATH des sessions SSH non interactives de macOS.
    const full = `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; ${command}`;
    try { return await run(ssh, [...this.#sshArgs(r, ['-T']), full], { timeout }); }
    catch (e) {
      if (e.code === 255) throw new UserError(explain(e.stderr), 502);
      throw new UserError(`Commande refusée par le Mac : ${e.stderr?.trim() || e.message}`, 502);
    }
  }

  /** Vérifie que l'hôte est bien un Mac et relève l'état de la machine Tart éventuelle. */
  async inspect(id) {
    const r = this.get(id);
    const [version, model, arch] = (await this.#exec(r, 'sw_vers -productVersion && sysctl -n hw.model && uname -m')).trim().split(/\r?\n/);
    const info = { version, model, arch, tart: null };
    if (r.tartVm) info.tart = await this.#tartState(r);
    return info;
  }

  async #tartState(r) {
    const vms = JSON.parse(await this.#exec(r, 'tart list --format json'));
    const vm = vms.find((v) => v.Name === r.tartVm && (v.Source ?? 'local') === 'local');
    if (!vm) throw new UserError(`La machine Tart « ${r.tartVm} » n'existe pas sur ce Mac.`, 404);
    return vm.Running === true || vm.State === 'running' ? 'running' : vm.State ?? 'stopped';
  }

  async power(id, action) {
    const r = this.get(id);
    if (!r.tartVm) throw new UserError('Aucune machine Tart n\'est associée à ce Mac.');
    if (action === 'stop') {
      this.disconnect(id);
      await this.#exec(r, `tart stop ${r.tartVm}`, 60000);
    } else if (await this.#tartState(r) !== 'running') {
      await this.#exec(r, `nohup tart run --no-graphics ${r.tartVm} </dev/null >/dev/null 2>&1 &`);
    }
  }

  async connect(id) {
    const r = this.get(id);
    const live = this.#live.get(id);
    if (live?.state === 'connected' && this.#bridge.has(live.token)) return { path: `/vnc/${live.token}` };
    if (live?.state === 'connecting') throw new UserError('Connexion déjà en cours.', 409);
    if (live) this.disconnect(id);
    const ssh = tools.ssh();
    if (!ssh) throw new UserError('Client OpenSSH introuvable.', 503);
    const entry = { state: 'connecting', error: null };
    this.#live.set(id, entry);
    try {
      let { target } = r;
      if (r.tartVm) {
        if (await this.#tartState(r) !== 'running') throw new UserError('Démarrez d\'abord la machine macOS.', 409);
        target = (await this.#exec(r, `tart ip --wait 60 ${r.tartVm}`, 75000)).trim();
        if (!net.isIP(target)) throw new UserError('Tart n\'a pas communiqué l\'adresse de la machine.', 502);
      }
      if (this.#live.get(id) !== entry) throw new UserError('Connexion annulée.', 409);
      const port = await freePort();
      const bracketed = target.includes(':') ? `[${target}]` : target;
      const child = entry.child = spawn(ssh, this.#sshArgs(r, ['-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:${bracketed}:${r.vncPort}`]),
        { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '', dead = false;
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
      const onEnd = () => {
        if (dead) return;
        dead = true;
        if (entry.token) this.#bridge.close(entry.token);
        if (this.#live.get(id) === entry) Object.assign(entry, { state: 'disconnected', error: explain(stderr) });
      };
      child.on('error', (e) => { stderr += e.message; onEnd(); }).on('close', onEnd);
      for (let i = 0; !dead && !(await canConnect(port)); i++) {
        if (i > 75) { child.kill(); throw new UserError('Le tunnel SSH ne s\'est pas ouvert.', 504); }
        await sleep(200);
      }
      if (dead) throw new UserError(explain(stderr), 502);
      entry.token = await this.#bridge.open('127.0.0.1', port);
      entry.state = 'connected';
      return { path: `/vnc/${entry.token}` };
    } catch (e) {
      entry.child?.kill();
      Object.assign(entry, { state: 'disconnected', error: e.message });
      throw e;
    }
  }

  disconnect(id) {
    const live = this.#live.get(id);
    if (!live) return;
    this.#live.delete(id);
    if (live.token) this.#bridge.close(live.token);
    live.child?.kill();
  }
  disconnectAll() { for (const id of [...this.#live.keys()]) this.disconnect(id); }
}
