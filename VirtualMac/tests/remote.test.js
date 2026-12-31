import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeMac } from './fake-mac.js';
import { firstMessage, startServer } from './helpers.js';

const skip = !fs.existsSync('/usr/sbin/sshd') && 'serveur OpenSSH absent';

test('module Mac : vérification, Tart, tunnel SSH et écran', { skip }, async () => {
  const mac = await fakeMac(18022, 18590);
  const s = await startServer(18007, { VIRTUALMAC_SSH_CONFIG: mac.sshConfig });
  try {
    const user = os.userInfo().username;
    const { body: r } = await s.call('POST', '/api/remotes', { name: 'Mac', host: '127.0.0.1', user, sshPort: 18022, vncPort: 18590, tartVm: 'sequoia' });
    const info = await s.call('POST', `/api/remotes/${r.id}/inspect`);
    assert.deepEqual(info.body, { version: '26.1', model: 'Mac16,10', arch: 'arm64', tart: 'stopped' });
    assert.equal((await s.call('POST', `/api/remotes/${r.id}/connect`)).status, 409, 'machine Tart arrêtée');
    assert.equal((await s.call('POST', `/api/remotes/${r.id}/power/start`)).status, 200);
    await sleep(300);
    const c = await s.call('POST', `/api/remotes/${r.id}/connect`);
    assert.equal(c.status, 200, c.body.error);
    assert.equal(await firstMessage(s, c.body.path), 'RFB 003.889\n');
    assert.equal((await s.call('POST', `/api/remotes/${r.id}/power/stop`)).status, 200);
    await assert.rejects(firstMessage(s, c.body.path), 'le jeton est révoqué à la déconnexion');

    fs.writeFileSync(path.join(mac.dir, 'known'), '');
    const unknown = await s.call('POST', `/api/remotes/${r.id}/inspect`);
    assert.equal(unknown.status, 502);
    assert.match(unknown.body.error, /identité SSH/);
  } finally { await s.close(); mac.close(); }
});
