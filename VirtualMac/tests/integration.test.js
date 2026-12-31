import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { tools } from '../server/config.js';
import { ConsoleBridge } from '../server/console.js';
import { firstMessage, startServer } from './helpers.js';

let s, vmId, backupId;
const img = (...a) => execFileSync(tools.qemuImg(), a);
before(async () => { s = await startServer(18006); });
after(() => s.close());

const rawGet = (headers) => new Promise((resolve) => { http.get({ host: '127.0.0.1', port: s.port, path: '/api/state', headers }, (r) => { r.resume(); resolve(r.statusCode); }); });

test('l\'accès exige la session, le bon hôte et la bonne origine', async () => {
  assert.equal(await rawGet({}), 401);
  assert.equal(await rawGet({ cookie: s.cookie }), 200);
  assert.equal(await rawGet({ cookie: s.cookie, host: 'pirate.example' }), 421);
  const evil = await fetch(`${s.origin}/api/vms`, { method: 'POST', headers: { origin: 'http://pirate.example', cookie: s.cookie } });
  assert.equal(evil.status, 403);
  const bad = await fetch(`${s.origin}/api/login`, { method: 'POST', headers: { origin: s.origin, 'content-type': 'application/json' }, body: '{"token":"faux"}' });
  assert.equal(bad.status, 401);
});

test('l\'importation refuse les fichiers inconnus et les disques dépendants', async () => {
  assert.equal((await s.call('PUT', '/api/images?name=x.iso', Buffer.from('non'))).status, 415);
  const base = path.join(s.data, 'base.qcow2'), child = path.join(s.data, 'child.qcow2');
  img('create', '-q', '-f', 'qcow2', base, '10M');
  img('create', '-q', '-f', 'qcow2', '-b', base, '-F', 'qcow2', child);
  const r = await s.call('PUT', '/api/images?name=child.qcow2', fs.readFileSync(child));
  assert.equal(r.status, 400);
  assert.match(r.body.error, /dépend d'un autre fichier/);
  assert.deepEqual(fs.readdirSync(path.join(s.data, 'images')), []);
});

test('une machine démarre et son écran est accessible par websockify', async () => {
  const disk = path.join(s.data, 'src.qcow2');
  img('create', '-q', '-f', 'qcow2', disk, '64M');
  const image = await s.call('PUT', '/api/images?name=src.qcow2', fs.readFileSync(disk));
  assert.equal(image.status, 201);
  const vm = await s.call('POST', '/api/vms', { name: 'Essai', memoryMB: 256, cpus: 1, diskGB: 1, diskImageId: image.body.id });
  assert.equal(vm.status, 201);
  vmId = vm.body.id;
  await s.waitVm(vmId, (v) => !v.op);
  const started = await s.call('POST', `/api/vms/${vmId}/start`);
  assert.equal(started.status, 200, started.body?.error);
  assert.equal((await s.call('POST', `/api/vms/${vmId}/start`)).status, 409);
  assert.equal((await s.call('PATCH', `/api/vms/${vmId}`, { cpus: 2 })).status, 409);

  const { body } = await s.call('POST', `/api/vms/${vmId}/console`);
  assert.equal(body.password.length, 8);
  if (process.platform === 'linux') {
    execFileSync('pkill', ['-P', String(s.child.pid), '-f', 'websockify_bridge']);
    await new Promise((r) => { setTimeout(r, 300); });
    const [a, b] = await Promise.all([1, 2].map(() => s.call('POST', `/api/vms/${vmId}/console`)));
    assert.equal(a.body.path, b.body.path);
    assert.notEqual(a.body.path, body.path, 'nouveau jeton après une panne de websockify');
    body.path = a.body.path;
  }
  assert.match(await firstMessage(s, body.path), /^RFB 003\.008/);
  await assert.rejects(firstMessage(s, body.path, { origin: 'http://pirate.example' }));
  await assert.rejects(firstMessage(s, body.path, { cookie: '' }));
  await assert.rejects(firstMessage(s, `/vnc/${'0'.repeat(48)}`));

  await s.call('POST', `/api/vms/${vmId}/kill`);
  const stopped = await s.vm(vmId);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.error, null);
  await assert.rejects(firstMessage(s, body.path));
});

test('des écrans ouverts en même temps ne s\'échangent jamais', async () => {
  const servers = await Promise.all([1, 2].map((n) => new Promise((resolve) => {
    const srv = net.createServer((c) => { c.on('error', () => {}); setTimeout(() => c.end(`écran-${n}`, 'latin1'), 50); }).listen(0, '127.0.0.1', () => resolve(srv));
  })));
  const bridge = new ConsoleBridge();
  const front = http.createServer().on('upgrade', (q, k, h) => bridge.handleUpgrade(q, k, h));
  await new Promise((r) => { front.listen(0, '127.0.0.1', r); });
  const tokens = await Promise.all(servers.map((x) => bridge.open('127.0.0.1', x.address().port)));
  const ctx = { port: front.address().port, origin: 'http://x', cookie: 'x' };
  await Promise.all(Array.from({ length: 60 }, async (_, i) => {
    assert.equal(await firstMessage(ctx, `/vnc/${tokens[i % 2]}`), `écran-${(i % 2) + 1}`);
  }));
  bridge.stop(); front.close(); front.closeAllConnections(); servers.forEach((x) => x.close());
});

test('sauvegarde, restauration, puis récupération après suppression', async () => {
  const disk = path.join(s.data, 'vms', vmId, 'disk.qcow2');
  const io = (cmd) => execFileSync('qemu-io', ['-f', 'qcow2', '-c', cmd, disk], { encoding: 'utf8' });
  io('write -P 0xaa 0 1M');
  backupId = (await s.call('POST', `/api/vms/${vmId}/backups`, { label: 'avant' })).body.id;
  assert.equal((await s.call('POST', `/api/vms/${vmId}/start`)).status, 409, 'démarrage refusé pendant la sauvegarde');
  assert.equal((await s.waitVm(vmId, (v) => !v.op)).error, null);
  io('write -P 0xbb 0 1M');
  await s.call('POST', `/api/backups/${backupId}/restore`);
  await s.waitVm(vmId, (v) => !v.op);
  assert.doesNotMatch(io('read -P 0xaa 0 1M'), /verification failed/);

  await s.call('DELETE', `/api/vms/${vmId}`);
  assert.equal(await s.vm(vmId), undefined);
  assert.equal((await s.call('POST', `/api/backups/${backupId}/restore`)).status, 202);
  await s.waitVm(vmId, (v) => v && !v.op);
  assert.doesNotMatch(io('read -P 0xaa 0 1M'), /verification failed/);
});

test('le disque s\'agrandit mais ne rétrécit pas', async () => {
  assert.equal((await s.call('PATCH', `/api/vms/${vmId}`, { diskGB: 2 })).body.diskGB, 2);
  assert.equal((await s.call('PATCH', `/api/vms/${vmId}`, { diskGB: 1 })).status, 400);
});

test('démarrage UEFI', async () => {
  const { body } = await s.call('POST', '/api/vms', { name: 'Uefi', memoryMB: 256, cpus: 1, diskGB: 1, firmware: 'uefi', guest: 'other' });
  assert.equal((await s.call('POST', `/api/vms/${body.id}/start`)).status, 200);
  await s.call('POST', `/api/vms/${body.id}/kill`);
  assert.equal((await s.call('DELETE', `/api/vms/${body.id}`)).status, 204);
});

test('une machine orpheline est détectée après un arrêt brutal de VirtualMac', async () => {
  await s.call('POST', `/api/vms/${vmId}/start`);
  await s.exit('SIGKILL');
  await s.relaunch();
  assert.equal((await s.vm(vmId)).state, 'orphan');
  assert.equal((await s.call('POST', `/api/vms/${vmId}/start`)).status, 409);
  assert.equal((await s.call('POST', `/api/vms/${vmId}/kill`)).status, 200);
  assert.equal((await s.vm(vmId)).state, 'stopped');
});
