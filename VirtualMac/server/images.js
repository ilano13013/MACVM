import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { dirs, tools } from './config.js';
import { UserError, isId, newId, readJson, requireSpace, run, writeJson } from './util.js';

/** Identifie un fichier d'après son contenu, jamais d'après sa seule extension. */
export async function detectFormat(file, name) {
  const fh = await fs.promises.open(file);
  try {
    const at = async (len, pos) => (await fh.read(Buffer.alloc(len), 0, len, pos)).buffer;
    const start = await at(68, 0);
    if (start.subarray(0, 4).toString('latin1') === 'QFI\xfb') return 'qcow2';
    if (start.subarray(0, 8).toString('latin1') === 'vhdxfile') return 'vhdx';
    if (start.readUInt32LE(64) === 0xbeda107f) return 'vdi';
    if ((await at(5, 32769)).toString('latin1') === 'CD001') return 'iso';
    const mbr = (await at(2, 510)).readUInt16BE(0) === 0x55aa;
    if (mbr && /\.(img|raw)$/i.test(name)) return 'raw';
  } finally { await fh.close(); }
  throw new UserError('Format non reconnu. Formats acceptés : ISO, QCOW2, VDI, VHDX et image disque brute (.img, .raw).', 415);
}

export class ImageStore {
  #file = (id) => path.join(dirs.images, `${id}.bin`);
  #meta = (id) => path.join(dirs.images, `${id}.json`);

  /** Efface les restes d'importations interrompues. */
  cleanup() {
    for (const f of fs.readdirSync(dirs.images)) if (f.endsWith('.part')) fs.rmSync(path.join(dirs.images, f), { force: true });
  }

  list() {
    return fs.readdirSync(dirs.images).filter((f) => /^[0-9a-f]{16}\.json$/.test(f))
      .map((f) => readJson(path.join(dirs.images, f)))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  }

  get(id) {
    const meta = isId(id) && readJson(this.#meta(id), null);
    if (!meta) throw new UserError('Image introuvable.', 404);
    return { ...meta, path: this.#file(id) };
  }

  async import(stream, rawName, size) {
    const name = path.basename(String(rawName || '').replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '').slice(0, 200);
    if (!name) throw new UserError('Nom de fichier manquant.');
    if (!(size > 0)) throw new UserError('Fichier vide ou taille inconnue.');
    await requireSpace(dirs.images, size);
    const id = newId(), part = path.join(dirs.images, `${id}.part`);
    try {
      await pipeline(stream, fs.createWriteStream(part, { flags: 'wx', mode: 0o600 }));
      if (fs.statSync(part).size !== size) throw new UserError('Importation incomplète.');
      const format = await detectFormat(part, name);
      if (format !== 'iso') {
        const info = JSON.parse(await run(tools.qemuImg(), ['info', '--output=json', '-f', format, part]));
        // Un disque peut désigner d'autres fichiers du PC : on refuse ces références.
        if (info['backing-filename'] || info['format-specific']?.data?.['data-file']) {
          throw new UserError('Ce disque dépend d\'un autre fichier : fusionnez-le avant de l\'importer.');
        }
      }
      const meta = { id, name, kind: format === 'iso' ? 'iso' : 'disk', format, size, addedAt: new Date().toISOString() };
      await fs.promises.rename(part, this.#file(id));
      writeJson(this.#meta(id), meta);
      return meta;
    } catch (e) { fs.rmSync(part, { force: true, maxRetries: 5 }); throw e; }
  }

  remove(id) {
    const { path: file } = this.get(id);
    fs.rmSync(file, { force: true, maxRetries: 5 });
    fs.rmSync(this.#meta(id), { force: true });
  }
}
