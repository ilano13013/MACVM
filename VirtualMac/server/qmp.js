import { EventEmitter } from 'node:events';

/**
 * Client QMP (protocole de contrôle de QEMU) sur l'entrée/sortie standard du processus.
 * Aucun port n'est ouvert : seul ce programme peut piloter la machine virtuelle.
 */
export class Qmp extends EventEmitter {
  #pending = new Map(); #next = 1; #buffer = ''; #input; #closed = false;

  constructor(output, input) {
    super();
    this.#input = input;
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    this.ready.catch(() => {});
    output.setEncoding('utf8').on('data', (d) => this.#feed(d)).on('close', () => this.#close());
    input.on('error', () => this.#close());
  }

  #feed(chunk) {
    this.#buffer += chunk;
    let i;
    while ((i = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, i).trim();
      this.#buffer = this.#buffer.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.QMP) this.execute('qmp_capabilities').then(() => this.resolveReady(msg.QMP.version), this.rejectReady);
      else if (msg.event) this.emit('event', msg.event, msg.data || {});
      else {
        const p = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (p) msg.error ? p.reject(new Error(msg.error.desc)) : p.resolve(msg.return);
      }
    }
  }

  #close() {
    if (this.#closed) return;
    this.#closed = true;
    const err = new Error('QEMU s\'est arrêté.');
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
    this.rejectReady(err);
  }

  execute(command, args) {
    if (this.#closed) return Promise.reject(new Error('QEMU s\'est arrêté.'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#input.write(`${JSON.stringify({ execute: command, arguments: args, id })}\n`);
    });
  }
}
