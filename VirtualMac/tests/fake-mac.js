import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Serveur minimal imitant « Partage d'écran » : RFB 003.889, authentification Apple (type 30), écran uni. */
export function fakeScreenSharing({ username, password, width = 320, height = 200 }) {
  const events = [];
  const server = net.createServer(async (sock) => {
    sock.on('error', () => {});
    let buf = Buffer.alloc(0), wake;
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); wake?.(); });
    const read = async (n) => {
      while (buf.length < n) await new Promise((r) => { wake = r; });
      const out = buf.subarray(0, n); buf = buf.subarray(n); return out;
    };
    sock.write('RFB 003.889\n');
    await read(12);
    sock.write(Buffer.from([2, 30, 33]));
    if ((await read(1))[0] !== 30) return sock.destroy();
    const dh = crypto.getDiffieHellman('modp2'), len = 128; // 1024 bits
    const pad = (b) => Buffer.concat([Buffer.alloc(len - b.length), b]);
    const pub = pad(dh.generateKeys());
    const head = Buffer.alloc(4); head.writeUInt16BE(2, 0); head.writeUInt16BE(len, 2);
    sock.write(Buffer.concat([head, pad(dh.getPrime()), pub]));
    const enc = Buffer.from(await read(128)), clientPub = await read(len);
    const key = crypto.createHash('md5').update(pad(dh.computeSecret(clientPub))).digest();
    const dec = crypto.createDecipheriv('aes-128-ecb', key, null).setAutoPadding(false);
    const plain = Buffer.concat([dec.update(enc), dec.final()]);
    const str = (o) => plain.subarray(o, plain.indexOf(0, o)).toString('utf8');
    const ok = str(0) === username && str(64) === password;
    events.push(ok ? 'auth-ok' : 'auth-refusée');
    sock.write(Buffer.from([0, 0, 0, ok ? 0 : 1]));
    if (!ok) return sock.end(Buffer.from([0, 0, 0, 0]));
    await read(1);
    const name = Buffer.from('Mac de test'), init = Buffer.alloc(24);
    init.writeUInt16BE(width, 0); init.writeUInt16BE(height, 2);
    init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0], 4); init.writeUInt32BE(name.length, 20);
    sock.write(Buffer.concat([init, name]));
    for (;;) {
      const type = (await read(1))[0];
      if (type === 0) await read(19);
      else if (type === 2) { const n = (await read(3)).readUInt16BE(1); await read(4 * n); }
      else if (type === 3) {
        const incremental = (await read(9))[0];
        if (incremental) continue;
        const h = Buffer.alloc(16); h.writeUInt16BE(1, 2); h.writeUInt16BE(width, 8); h.writeUInt16BE(height, 10);
        sock.write(Buffer.concat([h, Buffer.alloc(width * height * 4, Buffer.from([0x40, 0x90, 0x30, 0]))]));
      } else if (type === 4) { const k = await read(7); if (k[0]) events.push(`touche-${k.readUInt32BE(3)}`); }
      else if (type === 5) { const p = await read(5); if (p[0]) events.push('clic'); }
      else if (type === 6) { const n = (await read(7)).readInt32BE(3); await read(Math.abs(n)); }
      else return sock.destroy();
    }
  });
  return { server, events };
}

/** Faux Mac : vrai serveur SSH, commandes macOS et tart simulées. Aucun Mac réel n'est impliqué. */
export async function fakeMac(sshPort, vncPort) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakemac-')), bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const script = (n, body) => fs.writeFileSync(path.join(bin, n), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script('sw_vers', 'echo 26.1');
  script('sysctl', 'echo Mac16,10');
  script('uname', 'echo arm64');
  script('tart', `S=${dir}/running
case "$1" in
  list) if [ -e $S ]; then echo '[{"Source":"local","Name":"sequoia","State":"running","Running":true}]'; else echo '[{"Source":"local","Name":"sequoia","State":"stopped","Running":false}]'; fi;;
  run) touch $S; sleep 60;;
  stop) rm -f $S;;
  ip) echo 127.0.0.1;;
esac`);
  const key = (n) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, n)]);
  key('host'); key('user');
  fs.copyFileSync(path.join(dir, 'user.pub'), path.join(dir, 'authorized'));
  const [type, pub] = fs.readFileSync(path.join(dir, 'host.pub'), 'utf8').split(' ');
  fs.writeFileSync(path.join(dir, 'known'), `[127.0.0.1]:${sshPort} ${type} ${pub}\n`);
  fs.writeFileSync(path.join(dir, 'sshd_config'), `Port ${sshPort}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nAuthorizedKeysFile ${dir}/authorized\nStrictModes no\nPidFile none\nPasswordAuthentication no\nSetEnv PATH=${bin}:/usr/bin:/bin\n`);
  fs.writeFileSync(path.join(dir, 'ssh_config'), `IdentityFile ${dir}/user\nIdentitiesOnly yes\nUserKnownHostsFile ${dir}/known\n`);
  fs.mkdirSync('/run/sshd', { recursive: true });
  const proc = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(dir, 'sshd_config')], { stdio: 'ignore' });
  const screen = fakeScreenSharing({ username: 'moi', password: 'secret-très-long' });
  await new Promise((r) => screen.server.listen(vncPort, '127.0.0.1', r));
  await sleep(500);
  return { dir, sshConfig: path.join(dir, 'ssh_config'), events: screen.events, close: () => { proc.kill(); screen.server.close(); screen.server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
