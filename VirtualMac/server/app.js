import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { rootDir } from './config.js';
import { getHardware } from './hardware.js';
import { UserError } from './util.js';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

export function createServer({ port, token, images, vms, backups, remotes, bridge }) {
  const app = express();
  app.disable('x-powered-by');
  const cookieName = `virtualmac_${port}`;
  const session = crypto.randomBytes(32).toString('hex');
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  // Un nom de domaine externe pointant vers 127.0.0.1 (« DNS rebinding ») est refusé.
  const hostOk = (req) => hosts.includes(req.headers.host);
  const originOk = (req) => hosts.some((h) => req.headers.origin === `http://${h}`);
  const cookieOk = (req) => (req.headers.cookie ?? '').split(/;\s*/).some((c) => {
    const [k, v] = c.split('=');
    return k === cookieName && same(v ?? '', session);
  });

  app.use((req, res, next) => {
    if (!hostOk(req)) return res.status(421).json({ error: 'Hôte refusé.' });
    if (!['GET', 'HEAD'].includes(req.method) && !originOk(req)) return res.status(403).json({ error: 'Origine refusée.' });
    res.set({
      'Content-Security-Policy': `default-src 'self'; connect-src 'self' ${hosts.map((h) => `ws://${h}`).join(' ')}; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
    });
    next();
  });

  const json = express.json({ limit: '64kb' });
  app.post('/api/login', json, (req, res) => {
    if (!same(req.body?.token ?? '', token)) throw new UserError('Lien d\'accès invalide ou expiré.', 401);
    res.cookie(cookieName, session, { httpOnly: true, sameSite: 'strict', path: '/' });
    res.json({ ok: true });
  });
  app.use('/api', (req, res, next) => {
    if (!cookieOk(req)) return res.status(401).json({ error: 'Session requise.' });
    res.set('Cache-Control', 'no-store');
    next();
  });

  // L'image est reçue en flux direct, sans passer par la mémoire.
  app.put('/api/images', async (req, res) => {
    res.status(201).json(await images.import(req, req.query.name, Number(req.headers['content-length'])));
  });
  app.use('/api', json, (req, res, next) => { req.body ??= {}; next(); });

  app.get('/api/state', (req, res) => {
    const f = vms.lastFailure;
    res.json({ vms: vms.list(), images: images.list(), backups: backups.list(), remotes: remotes.list(), failure: f && Date.now() - f.at < 60000 ? f : null });
  });
  app.get('/api/hardware', async (req, res) => res.json(await getHardware(req.query.refresh === '1')));

  app.delete('/api/images/:id', (req, res) => {
    const user = vms.usesImage(req.params.id);
    if (user) throw new UserError(`Image utilisée par « ${user} ».`, 409);
    images.remove(req.params.id);
    res.status(204).end();
  });

  app.post('/api/vms', async (req, res) => res.status(201).json(await vms.create(req.body)));
  app.patch('/api/vms/:id', async (req, res) => res.json(await vms.update(req.params.id, req.body)));
  app.delete('/api/vms/:id', async (req, res) => { await vms.remove(req.params.id); res.status(204).end(); });
  app.post('/api/vms/:id/console', async (req, res) => res.json(await vms.console(req.params.id)));
  app.post('/api/vms/:id/backups', (req, res) => res.status(202).json({ id: backups.create(req.params.id, req.body.label) }));
  const actions = ['start', 'stop', 'restart', 'reset', 'kill'];
  app.post('/api/vms/:id/:action', async (req, res) => {
    if (!actions.includes(req.params.action)) throw new UserError('Action inconnue.', 404);
    await vms[req.params.action](req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/backups/:id/restore', (req, res) => { backups.restore(req.params.id); res.status(202).json({ ok: true }); });
  app.delete('/api/backups/:id', async (req, res) => { await backups.remove(req.params.id); res.status(204).end(); });

  app.post('/api/remotes', (req, res) => res.status(201).json(remotes.add(req.body)));
  app.put('/api/remotes/:id', (req, res) => res.json(remotes.update(req.params.id, req.body)));
  app.delete('/api/remotes/:id', (req, res) => { remotes.remove(req.params.id); res.status(204).end(); });
  app.post('/api/remotes/:id/inspect', async (req, res) => res.json(await remotes.inspect(req.params.id)));
  app.post('/api/remotes/:id/connect', async (req, res) => res.json(await remotes.connect(req.params.id)));
  app.post('/api/remotes/:id/disconnect', (req, res) => { remotes.disconnect(req.params.id); res.json({ ok: true }); });
  app.post('/api/remotes/:id/power/:action', async (req, res) => {
    if (!['start', 'stop'].includes(req.params.action)) throw new UserError('Action inconnue.', 404);
    await remotes.power(req.params.id, req.params.action);
    res.json({ ok: true });
  });
  app.use('/api', () => { throw new UserError('Adresse inconnue.', 404); });

  const dist = path.join(rootDir, 'dist');
  app.use(express.static(dist));
  app.use((req, res) => {
    if (fs.existsSync(path.join(dist, 'index.html'))) res.status(404).send('Page introuvable.');
    else res.status(503).send('Interface non compilée : exécutez « npm run build ».');
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500 && !(err instanceof UserError)) console.error(err);
    res.status(status).json({ error: err.message });
  });

  const server = http.createServer(app);
  server.requestTimeout = 0; // l'importation d'une grosse image peut dépasser 5 minutes
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (!hostOk(req) || !originOk(req) || !cookieOk(req)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    bridge.handleUpgrade(req, socket, head);
  });
  return server;
}
