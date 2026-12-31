import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from './app.js';
import { BackupStore } from './backups.js';
import { dataDir, ensureDirs, isWindows, port } from './config.js';
import { ConsoleBridge } from './console.js';
import { getHardware } from './hardware.js';
import { ImageStore } from './images.js';
import { RemoteManager } from './remotes.js';
import { VmManager } from './vms.js';

ensureDirs();
const token = process.env.VIRTUALMAC_TOKEN || crypto.randomBytes(24).toString('base64url');
const bridge = new ConsoleBridge();
const images = new ImageStore();
const vms = new VmManager(images, bridge);
const remotes = new RemoteManager(bridge);
const backups = new BackupStore(vms);
const server = createServer({ port, token, images, vms, backups, remotes, bridge });

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE'
    ? `Le port ${port} est déjà utilisé : VirtualMac est peut-être déjà ouvert.` : e.message);
  process.exit(1);
});

// Rien n'est modifié sur le disque avant d'avoir obtenu le port : une seconde instance s'arrête ici.
server.listen(port, '127.0.0.1', async () => {
  images.cleanup();
  backups.cleanup();
  await vms.load();
  const url = `http://127.0.0.1:${port}/#token=${token}`;
  console.log(`VirtualMac est prêt. Lien d'accès personnel :\n\n  ${url}\n\nDonnées : ${dataDir}\nCtrl+C pour quitter (les machines seront éteintes proprement).`);
  getHardware().catch((e) => console.error('Analyse du matériel :', e.message));
  if (isWindows && !process.env.VIRTUALMAC_NO_BROWSER) {
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log('Arrêt des machines virtuelles (60 s au maximum)…');
  await vms.shutdownAll();
  remotes.disconnectAll();
  bridge.stop();
  process.exit(0);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, shutdown);
