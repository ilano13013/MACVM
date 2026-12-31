import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { rootDir } from '../server/config.js';

export async function startServer(port, env = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'virtualmac-test-'));
  let log = '';
  const launch = async () => {
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: rootDir, env: { ...process.env, VIRTUALMAC_DATA: data, VIRTUALMAC_PORT: String(port), VIRTUALMAC_TOKEN: 'jeton-de-test', VIRTUALMAC_NO_BROWSER: '1', ...env },
    });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
    for (let i = 0; !log.includes('est prêt'); i++) { if (i > 100 || child.exitCode !== null) throw new Error(`Serveur non démarré : ${log}`); await sleep(100); }
    log = '';
    return child;
  };
  const origin = `http://127.0.0.1:${port}`;
  const ctx = { data, origin, port, cookie: '', child: await launch() };
  ctx.login = async () => {
    const r = await fetch(`${origin}/api/login`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"token":"jeton-de-test"}' });
    ctx.cookie = r.headers.get('set-cookie').split(';')[0];
  };
  ctx.call = async (method, url, body) => {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(origin + url, { method, headers: { origin, cookie: ctx.cookie, ...(raw ? {} : { 'content-type': 'application/json' }) }, body: raw ? body : body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  ctx.vm = async (id) => (await ctx.call('GET', '/api/state')).body.vms.find((v) => v.id === id);
  ctx.waitVm = async (id, test) => {
    for (let i = 0; i < 300; i++) { const v = await ctx.vm(id); if (test(v)) return v; await sleep(100); }
    throw new Error(`Délai dépassé : ${JSON.stringify(await ctx.vm(id))}`);
  };
  ctx.exit = (signal = 'SIGTERM') => new Promise((r) => { ctx.child.once('close', r); ctx.child.kill(signal); });
  ctx.relaunch = async () => { ctx.child = await launch(); await ctx.login(); };
  ctx.close = async () => { if (ctx.child.exitCode === null && ctx.child.signalCode === null) await ctx.exit(); fs.rmSync(data, { recursive: true, force: true }); };
  await ctx.login();
  return ctx;
}

/** Ouvre l'écran par la chaîne complète et renvoie le premier message du serveur VNC. */
export function firstMessage(ctx, url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}${url}`, { headers: { origin: ctx.origin, cookie: ctx.cookie, ...headers } });
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (e) => { resolve(Buffer.from(e.data).toString('latin1')); ws.close(); };
    ws.onerror = ws.onclose = () => reject(new Error('WebSocket refusé'));
  });
}
