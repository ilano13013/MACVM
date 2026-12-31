import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { rootDir, tools } from './config.js';
import { UserError } from './util.js';

/** Pont navigateur <-> websockify <-> serveur VNC. */
export class ConsoleBridge {
  #proc; #starting; #tokens = new Set(); #acks = new Map();

  #start() {
    this.#starting ??= new Promise((resolve, reject) => {
      const python = tools.python();
      if (!python) throw new UserError('websockify n\'est pas installé (voir la page Matériel).', 503);
      const child = spawn(python, ['-u', path.join(rootDir, 'server', 'websockify_bridge.py')],
        { windowsHide: true, detached: process.platform !== 'win32' });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
      child.stdin.on('error', () => {});
      const fail = (why) => {
        const err = new Error(`websockify s'est arrêté : ${why}`);
        this.#starting = this.#proc = undefined;
        this.#tokens.clear();
        for (const a of this.#acks.values()) a.reject(err);
        this.#acks.clear();
        reject(err);
      };
      child.on('error', (e) => fail(e.message));
      child.on('close', (code) => fail(stderr.trim() || `code ${code}`));
      createInterface({ input: child.stdout }).on('line', (line) => {
        const [word, value] = line.split(' ');
        if (word === 'PORT') { this.#proc = { child, port: Number(value) }; resolve(this.#proc); }
        else if (word === 'OK') { this.#acks.get(value)?.resolve(); this.#acks.delete(value); }
      });
    }).catch((e) => { this.#starting = undefined; throw e; });
    return this.#starting;
  }

  /** Autorise l'accès à un serveur VNC et renvoie le jeton correspondant. */
  async open(host, port) {
    const { child } = await this.#start();
    const token = crypto.randomBytes(24).toString('hex');
    const ack = new Promise((resolve, reject) => this.#acks.set(token, { resolve, reject }));
    child.stdin.write(`add ${token} ${host} ${port}\n`);
    await ack;
    this.#tokens.add(token);
    return token;
  }

  /** Faux après un redémarrage de websockify : il faut alors un nouveau jeton. */
  has(token) { return this.#tokens.has(token); }

  close(token) {
    if (this.#tokens.delete(token)) this.#proc?.child.stdin.write(`del ${token}\n`);
  }

  /** Relaie une demande WebSocket déjà authentifiée vers websockify. */
  handleUpgrade(req, socket, head) {
    const token = req.url.match(/^\/vnc\/([0-9a-f]{48})$/)?.[1];
    if (!token || !this.#tokens.has(token)) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    const up = net.connect(this.#proc.port, '127.0.0.1', () => {
      const lines = [`GET /?token=${token} HTTP/1.1`, `Host: 127.0.0.1:${this.#proc?.port}`, 'Upgrade: websocket', 'Connection: Upgrade'];
      for (const [k, v] of Object.entries(req.headers)) if (k.startsWith('sec-websocket-')) lines.push(`${k}: ${v}`);
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    socket.setNoDelay(true); up.setNoDelay(true);
    const end = () => { up.destroy(); socket.destroy(); };
    for (const s of [up, socket]) s.on('error', end).on('close', end);
  }

  stop() { this.#proc?.child.stdin.end(); }
}
