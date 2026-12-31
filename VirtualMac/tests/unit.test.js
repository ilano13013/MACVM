import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findings } from '../server/hardware.js';
import { detectFormat } from '../server/images.js';
import { validateRemote } from '../server/remotes.js';
import { qemuArgs, validateConfig } from '../server/vm-config.js';

test('la configuration est validée', () => {
  assert.equal(validateConfig({ name: ' Test ' }).name, 'Test');
  assert.throws(() => validateConfig({ name: '' }), /Nom/);
  assert.throws(() => validateConfig({ name: 'a', memoryMB: 1e9 }), /Mémoire/);
  assert.throws(() => validateConfig({ name: 'a', cpus: '2' }), /Processeurs/);
  assert.throws(() => validateConfig({ name: 'a', guest: 'macos' }), /Système invité/);
  assert.throws(() => validateConfig({ diskGB: 5 }, { name: 'a', diskGB: 10 }), /agrandi/);
  assert.equal('danger' in validateConfig({ name: 'a', danger: 1 }), false);
});

test('la ligne de commande QEMU reste locale et supporte les chemins Windows', () => {
  const vm = { id: 'x', ...validateConfig({ name: 'a' }) };
  const args = qemuArgs(vm, { dir: 'C:\\Mes VM, test', accel: 'whpx', isoPath: 'D:\\a,b.iso' });
  const line = args.join(' ');
  assert.match(line, /-accel whpx/);
  assert.doesNotMatch(line, /-cpu/);
  assert.match(line, /-vnc 127\.0\.0\.1:0,to=199,password=on/);
  const cd = JSON.parse(args.find((a) => a.includes('"cd0"')));
  assert.equal(cd.file.filename, 'D:\\a,b.iso');
  assert.equal(cd['read-only'], true);
  assert.match(qemuArgs({ ...vm, network: false }, { dir: '.', accel: 'tcg' }).join(' '), /-nic none/);
});

test('les constats expliquent les incompatibilités d\'un PC Windows', () => {
  const h = {
    platform: 'win32', arch: 'x64', qemu: { version: '10.1' }, accel: { selected: 'tcg', failed: [{ accel: 'whpx', detail: 'No accelerator found' }] },
    uefi: true, websockify: false, ssh: true, memoryMB: 16000, freeDiskGB: 100, apple: false,
    audit: { Machine: { HypervisorPresent: false }, Cpu: { FirmwareVirtualization: false }, Features: { HypervisorPlatform: 'Désactivé' } },
  };
  const by = Object.fromEntries(findings(h).map((f) => [f.topic, f]));
  assert.match(by['Accélération'].text, /BIOS.*Désactivé/s);
  assert.equal(by['macOS local'].level, 'incompatible');
  assert.equal(by.Affichage.level, 'bloquant');
  assert.equal(findings({ ...h, qemu: { version: null } })[0].level, 'bloquant');
});

test('les formats sont reconnus par leur contenu', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmfmt-'));
  const check = (buf, name) => { const f = path.join(dir, 'f'); fs.writeFileSync(f, buf); return detectFormat(f, name); };
  const iso = Buffer.alloc(40000); iso.write('CD001', 32769);
  const raw = Buffer.alloc(1024); raw[510] = 0x55; raw[511] = 0xaa;
  assert.equal(await check(iso, 'x.iso'), 'iso');
  assert.equal(await check(raw, 'x.img'), 'raw');
  await assert.rejects(check(Buffer.from('bonjour'), 'faux.iso'), /Format non reconnu/);
  fs.rmSync(dir, { recursive: true });
});

test('les adresses de Mac ne peuvent pas injecter d\'options SSH', () => {
  const ok = { name: 'm', host: 'mac.local', user: 'moi' };
  assert.equal(validateRemote(ok).vncPort, 5900);
  for (const bad of [{ host: '-oProxyCommand=x' }, { host: 'a b' }, { user: '-l' }, { user: 'a;b' }, { target: '$(id)' }, { tartVm: 'a; rm' }, { sshPort: 0 }]) {
    assert.throws(() => validateRemote({ ...ok, ...bad }));
  }
});
