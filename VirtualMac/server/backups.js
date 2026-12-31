import fs from 'node:fs';
import path from 'node:path';
import { dirs } from './config.js';
import { UserError, isId, newId, readJson, removeTree, writeJson } from './util.js';
import { convertDisk } from './vms.js';

/** Sauvegardes complètes et autonomes : elles survivent à la suppression de la machine. */
export class BackupStore {
  #vms; #busy = new Set();
  constructor(vms) { this.#vms = vms; }

  cleanup() {
    // Une sauvegarde sans fiche a été interrompue : elle est inutilisable.
    for (const id of fs.readdirSync(dirs.backups).filter(isId)) {
      if (!fs.existsSync(path.join(dirs.backups, id, 'backup.json'))) fs.rmSync(path.join(dirs.backups, id), { recursive: true, force: true });
    }
  }

  #dir = (id) => path.join(dirs.backups, id);

  list() {
    return fs.readdirSync(dirs.backups).filter(isId).map((id) => readJson(path.join(this.#dir(id), 'backup.json'), null)).filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((b) => ({ ...b, vmExists: this.#vms.has(b.vm.id) }));
  }

  get(id) {
    const meta = isId(id) && readJson(path.join(this.#dir(id), 'backup.json'), null);
    if (!meta) throw new UserError('Sauvegarde introuvable.', 404);
    return meta;
  }

  create(vmId, label) {
    const vm = this.#vms.get(vmId);
    const id = newId(), dir = this.#dir(id);
    this.#vms.background(vm, 'backup', async (onProgress) => {
      fs.mkdirSync(dir, { mode: 0o700 });
      try {
        const src = this.#vms.dir(vmId), dest = path.join(dir, 'disk.qcow2');
        await convertDisk(path.join(src, 'disk.qcow2'), 'qcow2', dest, { compress: true, onProgress });
        const vars = path.join(src, 'efi-vars.fd');
        if (fs.existsSync(vars)) fs.copyFileSync(vars, path.join(dir, 'efi-vars.fd'));
        // Écrite en dernier : sa présence atteste que la sauvegarde est complète.
        writeJson(path.join(dir, 'backup.json'), {
          id, label: String(label ?? '').trim().slice(0, 100), createdAt: new Date().toISOString(),
          size: fs.statSync(dest).size, vm: { ...vm.config },
        });
      } catch (e) { await removeTree(dir); throw e; }
    });
    return id;
  }

  restore(id) {
    const meta = this.get(id);
    if (this.#busy.has(id)) throw new UserError('Cette sauvegarde est déjà utilisée.', 409);
    this.#vms.restore(meta, this.#dir(id));
    this.#busy.add(id);
    this.#vms.get(meta.vm.id).opDone.finally(() => this.#busy.delete(id));
  }

  async remove(id) {
    this.get(id);
    if (this.#busy.has(id)) throw new UserError('Restauration en cours depuis cette sauvegarde.', 409);
    await removeTree(this.#dir(id));
  }
}
