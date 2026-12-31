import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dirs, findUefi, isWindows, tools } from './config.js';
import { getHardware } from './hardware.js';
import { Qmp } from './qmp.js';
import { UserError, isId, newId, readJson, removeTree, requireSpace, run, sleep, writeJson } from './util.js';
import { qemuArgs, validateConfig } from './vm-config.js';

/** Vérifie qu'un numéro de processus désigne bien le QEMU de cette machine (les numéros sont recyclés). */
async function isOurQemu(pid, id) {
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return false; }
  try {
    const cmd = isWindows
      ? await run('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`], { timeout: 20000 })
      : process.platform === 'linux' ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') : await run('ps', ['-o', 'command=', '-p', String(pid)]);
    return cmd.includes(`virtualmac-${id}`);
  } catch { return false; }
}

const percent = (onProgress) => (chunk) => {
  const m = [...chunk.matchAll(/\(([\d.]+)\/100%\)/g)].pop();
  if (m) onProgress(Math.floor(Number(m[1])));
};

/** Copie un disque vers un QCOW2 autonome. Le fichier final n'apparaît que s'il est complet. */
export async function convertDisk(src, format, dest, { compress = false, onProgress = () => {} } = {}) {
  const info = JSON.parse(await run(tools.qemuImg(), ['info', '--output=json', '-f', format, src]));
  await requireSpace(path.dirname(dest), info['actual-size'] ?? fs.statSync(src).size);
  const tmp = `${dest}.tmp`;
  try {
    const convert = (...options) => run(tools.qemuImg(), ['convert', '-p', '-W', '-m', '8', ...options, '-f', format, '-O', 'qcow2', src, tmp], { onStdout: percent(onProgress) });
    if (!compress) await convert();
    // zstd est environ dix fois plus rapide, mais absent de certaines compilations de QEMU.
    else await convert('-c', '-o', 'compression_type=zstd').catch((e) => { if (/zstd|compression/i.test(e.message)) return convert('-c'); throw e; });
    await run(tools.qemuImg(), ['check', '-f', 'qcow2', tmp]);
    await fs.promises.rename(tmp, dest);
  } finally { await fs.promises.rm(tmp, { force: true, maxRetries: 5 }); }
  return info['virtual-size'];
}

export class VmManager {
  #vms = new Map(); #images; #bridge; #closing = false;

  constructor(images, bridge) { this.#images = images; this.#bridge = bridge; }

  async load() {
    for (const id of fs.readdirSync(dirs.vms).filter(isId)) {
      const config = readJson(path.join(dirs.vms, id, 'vm.json'), null);
      // Pas de configuration : création interrompue avant la fin.
      if (!config) { await removeTree(path.join(dirs.vms, id)); continue; }
      const vm = this.#register(config);
      const pid = readJson(this.#runFile(id), null)?.pid;
      if (pid && await isOurQemu(pid, id)) {
        vm.state = 'orphan'; vm.pid = pid;
        vm.error = 'Cette machine tourne encore depuis une session précédente, hors de contrôle. Éteignez-la depuis le système invité si possible, sinon forcez l\'arrêt.';
      } else fs.rmSync(this.#runFile(id), { force: true });
    }
  }

  #register(config) {
    const vm = { config, state: 'stopped', error: null, op: null };
    this.#vms.set(config.id, vm);
    return vm;
  }

  dir = (id) => path.join(dirs.vms, id);
  #runFile = (id) => path.join(this.dir(id), 'run.json');
  #save = (vm) => writeJson(path.join(this.dir(vm.config.id), 'vm.json'), vm.config);

  has(id) { return this.#vms.has(id); }
  get(id) {
    const vm = this.#vms.get(id);
    if (!vm) throw new UserError('Machine introuvable.', 404);
    return vm;
  }

  view(vm) {
    let diskUsed = 0;
    try { const s = fs.statSync(path.join(this.dir(vm.config.id), 'disk.qcow2')); diskUsed = s.blocks ? s.blocks * 512 : s.size; } catch { /* en création */ }
    return { ...vm.config, state: vm.state, error: vm.error, op: vm.op, accel: vm.accel ?? null, startedAt: vm.startedAt ?? null, restarting: !!vm.restart, diskUsed };
  }
  list() {
    return [...this.#vms.values()].map((v) => this.view(v)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  usesImage(id) { return [...this.#vms.values()].find((v) => v.config.isoId === id || v.sourceImage === id)?.config.name; }

  #checkIso(config) {
    if (config.isoId && this.#images.get(config.isoId).kind !== 'iso') throw new UserError('Le lecteur de CD n\'accepte que des images ISO.');
  }

  assertIdle(vm) {
    if (vm.op) throw new UserError('Une opération est déjà en cours sur cette machine.', 409);
    if (vm.state !== 'stopped') throw new UserError('Arrêtez d\'abord la machine.', 409);
  }

  /** Exécute une opération longue en tâche de fond, visible dans l'interface. */
  background(vm, type, work) {
    this.assertIdle(vm);
    vm.op = { type, progress: 0 };
    vm.error = null;
    const done = work((p) => { vm.op.progress = p; })
      .catch((e) => { vm.error = e.message; if (!(e instanceof UserError)) console.error(e); })
      .finally(() => { vm.op = null; });
    vm.opDone = done;
    return done;
  }

  async create(input) {
    const config = { id: newId(), ...validateConfig(input), createdAt: new Date().toISOString() };
    this.#checkIso(config);
    const source = input.diskImageId ? this.#images.get(input.diskImageId) : null;
    if (source && source.kind !== 'disk') throw new UserError('Cette image n\'est pas un disque.');
    const dir = this.dir(config.id), disk = path.join(dir, 'disk.qcow2');
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      if (config.firmware === 'uefi') fs.copyFileSync(findUefi().vars, path.join(dir, 'efi-vars.fd'));
      if (!source) await run(tools.qemuImg(), ['create', '-q', '-f', 'qcow2', disk, `${config.diskGB}G`]);
    } catch (e) { await removeTree(dir); throw e; }
    const vm = this.#register(config);
    if (!source) { this.#save(vm); return this.view(vm); }

    vm.sourceImage = source.id;
    this.background(vm, 'import', async (onProgress) => {
      try {
        const size = await convertDisk(source.path, source.format, disk, { onProgress });
        const gb = Math.ceil(size / 2 ** 30);
        if (config.diskGB * 2 ** 30 > size) await run(tools.qemuImg(), ['resize', '-q', '-f', 'qcow2', disk, `${config.diskGB}G`]);
        else config.diskGB = gb;
        this.#save(vm);
      } catch (e) {
        this.#vms.delete(config.id);
        await removeTree(dir);
        this.lastFailure = { at: Date.now(), message: `Création de « ${config.name} » : ${e.message}` };
        throw e;
      } finally { vm.sourceImage = null; }
    });
    return this.view(vm);
  }

  async update(id, input) {
    const vm = this.get(id);
    this.assertIdle(vm);
    const { firmware, guest } = vm.config; // fixés à la création : les changer empêcherait le démarrage
    const next = validateConfig({ ...input, firmware, guest }, vm.config);
    this.#checkIso(next);
    const grow = next.diskGB > vm.config.diskGB;
    vm.op = { type: 'update', progress: 0 };
    try {
      if (grow) await run(tools.qemuImg(), ['resize', '-q', '-f', 'qcow2', path.join(this.dir(id), 'disk.qcow2'), `${next.diskGB}G`]);
      Object.assign(vm.config, next);
      this.#save(vm);
    } finally { vm.op = null; }
    return this.view(vm);
  }

  async remove(id) {
    const vm = this.get(id);
    this.assertIdle(vm);
    vm.op = { type: 'delete', progress: 0 };
    try {
      await removeTree(this.dir(id));
      this.#vms.delete(id);
    } finally { vm.op = null; }
  }

  /** Remplace (ou recrée) une machine à partir d'une sauvegarde. */
  restore(meta, backupDir) {
    const id = meta.vm.id;
    const vm = this.#vms.get(id);
    if (vm) this.assertIdle(vm);
    const isNew = !vm;
    const target = vm ?? this.#register({ ...meta.vm });
    fs.mkdirSync(this.dir(id), { recursive: true, mode: 0o700 });
    this.background(target, 'restore', async (onProgress) => {
      try {
        await convertDisk(path.join(backupDir, 'disk.qcow2'), 'qcow2', path.join(this.dir(id), 'disk.qcow2'), { onProgress });
        const vars = path.join(backupDir, 'efi-vars.fd');
        if (fs.existsSync(vars)) fs.copyFileSync(vars, path.join(this.dir(id), 'efi-vars.fd'));
        const isoId = this.#images.list().some((i) => i.id === meta.vm.isoId) ? meta.vm.isoId : null;
        target.config = { ...meta.vm, isoId };
        this.#save(target);
      } catch (e) {
        if (isNew) { this.#vms.delete(id); await removeTree(this.dir(id)); }
        this.lastFailure = { at: Date.now(), message: `Restauration : ${e.message}` };
        throw e;
      }
    });
  }

  async start(id) {
    const vm = this.get(id);
    this.assertIdle(vm);
    if (this.#closing) throw new UserError('VirtualMac est en cours d\'arrêt.', 503);
    vm.state = 'starting'; vm.error = null; vm.expected = false;
    let child;
    try {
      const { accel } = await getHardware();
      const qemu = tools.qemu();
      if (!qemu || !accel.selected) throw new UserError('QEMU est introuvable (voir la page Matériel).', 503);
      const uefi = vm.config.firmware === 'uefi' ? findUefi() : null;
      if (vm.config.firmware === 'uefi' && !uefi) throw new UserError('Micrologiciel UEFI introuvable.', 503);
      const args = qemuArgs(vm.config, {
        dir: this.dir(id), accel: accel.selected, uefi,
        isoPath: vm.config.isoId ? this.#images.get(vm.config.isoId).path : null,
      });
      // detached : sous Linux/macOS, Ctrl+C ne doit pas tuer brutalement les machines.
      child = spawn(qemu, args, { cwd: this.dir(id), windowsHide: true, detached: !isWindows });
      vm.child = child;
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (d) => {
        stderr = (stderr + d).slice(-3000);
        fs.appendFile(path.join(this.dir(id), 'qemu.log'), d, () => {});
      });
      vm.exited = new Promise((resolve) => {
        child.on('error', (e) => { stderr += e.message; if (!child.pid) { this.#onExit(vm, -1, stderr); resolve(); } });
        child.on('close', (code) => { this.#onExit(vm, code, stderr); resolve(); });
      });
      if (child.pid) writeJson(this.#runFile(id), { pid: child.pid });

      vm.qmp = new Qmp(child.stdout, child.stdin);
      vm.qmp.on('event', (name, data) => {
        // Le système invité s'éteint lui-même : l'arrêt est normal.
        if (name === 'SHUTDOWN') { vm.expected = true; if (vm.state === 'running') vm.state = 'stopping'; }
        if (name === 'BLOCK_IO_ERROR') vm.error = `Erreur d'écriture disque : ${data.reason ?? 'inconnue'}. Vérifiez l'espace libre.`;
      });
      await Promise.race([vm.qmp.ready, sleep(30000).then(() => { throw new Error('QEMU ne répond pas.'); })]);
      vm.password = crypto.randomBytes(6).toString('base64url'); // 8 caractères, maximum du protocole VNC
      await vm.qmp.execute('set_password', { protocol: 'vnc', password: vm.password });
      vm.vncPort = Number((await vm.qmp.execute('query-vnc')).service);
      Object.assign(vm, { state: 'running', accel: accel.selected, startedAt: new Date().toISOString() });
      return this.view(vm);
    } catch (e) {
      if (child?.pid) { child.kill('SIGKILL'); await vm.exited; } else vm.state = 'stopped';
      vm.error ??= e.message;
      throw e instanceof UserError ? e : new UserError(vm.error, 500);
    }
  }

  #onExit(vm, code, stderr) {
    if (vm.token) this.#bridge.close(vm.token);
    fs.rmSync(this.#runFile(vm.config.id), { force: true });
    if (!vm.expected) vm.error = `QEMU s'est arrêté de façon inattendue (code ${code}). ${stderr.trim()}`.trim();
    const restart = vm.restart && !this.#closing;
    Object.assign(vm, { state: 'stopped', child: null, qmp: null, token: null, password: null, startedAt: null, accel: null, restart: false });
    if (restart) this.start(vm.config.id).catch((e) => { vm.error = e.message; });
  }

  #running(id) {
    const vm = this.get(id);
    if (!vm.qmp || !['running', 'stopping'].includes(vm.state)) throw new UserError('La machine n\'est pas démarrée.', 409);
    return vm;
  }

  /** Équivaut à un appui sur le bouton d'alimentation : l'invité s'éteint proprement. */
  async stop(id) {
    const vm = this.#running(id);
    vm.restart = false;
    vm.error = null;
    await vm.qmp.execute('system_powerdown');
    this.#watchShutdown(vm);
  }

  async restart(id) {
    const vm = this.#running(id);
    vm.restart = true;
    vm.error = null;
    await vm.qmp.execute('system_powerdown');
    this.#watchShutdown(vm);
  }

  #watchShutdown(vm) {
    const { child } = vm;
    clearTimeout(vm.timer);
    vm.timer = setTimeout(() => {
      if (vm.child !== child) return;
      vm.restart = false;
      vm.error = 'Le système invité n\'a pas répondu à la demande d\'arrêt. Éteignez-le depuis son propre menu ou forcez l\'arrêt.';
    }, 120000);
    vm.timer.unref();
  }

  async reset(id) { await this.#running(id).qmp.execute('system_reset'); }

  async kill(id) {
    const vm = this.get(id);
    if (vm.state === 'orphan') {
      if (await isOurQemu(vm.pid, id)) {
        process.kill(vm.pid, 'SIGKILL');
        for (let i = 0; i < 50 && await isOurQemu(vm.pid, id); i++) await sleep(100);
      }
      fs.rmSync(this.#runFile(id), { force: true });
      Object.assign(vm, { state: 'stopped', error: null, pid: null });
      return;
    }
    if (!vm.child) throw new UserError('La machine n\'est pas démarrée.', 409);
    vm.restart = false; vm.expected = true;
    const { child, exited } = vm;
    vm.qmp?.execute('quit').catch(() => {}); // quit vide les caches disque de QEMU
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    await exited;
    clearTimeout(timer);
  }

  async console(id) {
    const vm = this.#running(id);
    if (!this.#bridge.has(vm.token)) {
      // Une seule ouverture à la fois, même si deux onglets la demandent ensemble.
      vm.opening ??= this.#bridge.open('127.0.0.1', vm.vncPort).then((t) => { vm.token = t; }).finally(() => { vm.opening = null; });
      await vm.opening;
      if (!vm.qmp) { this.#bridge.close(vm.token); vm.token = null; throw new UserError('La machine vient de s\'arrêter.', 409); }
    }
    return { path: `/vnc/${vm.token}`, password: vm.password };
  }

  /** Fermeture de l'application : arrêt propre, puis forcé après le délai. */
  async shutdownAll(timeout = 60000) {
    this.#closing = true;
    await Promise.all([...this.#vms.values()].map(async (vm) => {
      if (vm.op) await vm.opDone;
      if (!vm.child) return;
      vm.restart = false;
      vm.qmp?.execute('system_powerdown').catch(() => {});
      await Promise.race([vm.exited, sleep(timeout)]);
      if (vm.child) await this.kill(vm.config.id);
    }));
  }
}
