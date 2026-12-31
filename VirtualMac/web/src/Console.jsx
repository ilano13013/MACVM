import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { api } from './api.js';
import { Kill } from './Machines.jsx';
import { Field, FormDialog, useApp } from './ui.jsx';

function Credentials({ types, onSend, onClose }) {
  const [c, setC] = useState({ username: '', password: '' });
  return (
    <FormDialog title="Connexion à macOS" submit="Se connecter" onClose={onClose} onSubmit={async () => onSend(c)}>
      <p>Saisissez le compte macOS autorisé pour le partage d'écran. Il n'est pas enregistré.</p>
      {types.includes('username') && <Field label="Utilisateur"><input value={c.username} onChange={(e) => setC({ ...c, username: e.target.value })} required autoFocus autoComplete="off" /></Field>}
      <Field label="Mot de passe"><input type="password" value={c.password} onChange={(e) => setC({ ...c, password: e.target.value })} required autoComplete="off" /></Field>
    </FormDialog>
  );
}

export default function Console({ target }) {
  const { state, act, closeConsole } = useApp();
  const isVm = target.kind === 'vm';
  const item = (isVm ? state.vms : state.remotes).find((x) => x.id === target.id);
  const live = isVm ? ['running', 'stopping'].includes(item?.state) : true;
  const frame = useRef(), screen = useRef(), rfb = useRef();
  const [status, setStatus] = useState('connecting'), [message, setMessage] = useState('');
  const [fit, setFit] = useState('scale'), [attempt, setAttempt] = useState(0);
  const [creds, setCreds] = useState(null), [kill, setKill] = useState(false), [full, setFull] = useState(false);
  const fitRef = useRef(fit), sent = useRef(false);

  const applyFit = useCallback((r) => {
    r.scaleViewport = fitRef.current !== 'real';
    r.resizeSession = fitRef.current === 'resize';
    r.clipViewport = r.dragViewport = false;
  }, []);

  useEffect(() => {
    if (!live) { setStatus('off'); return undefined; }
    let dead = false, r, timer;
    setStatus('connecting'); setMessage('');
    api('POST', isVm ? `/vms/${target.id}/console` : `/remotes/${target.id}/connect`).then(({ path, password }) => {
      if (dead) return;
      r = rfb.current = new RFB(screen.current, `ws://${window.location.host}${path}`, { shared: true, credentials: password ? { password } : {} });
      r.background = '#101614';
      applyFit(r);
      let refused = false;
      r.addEventListener('connect', () => { setStatus('connected'); r.focus(); });
      r.addEventListener('credentialsrequired', (e) => { sent.current = false; setCreds(e.detail.types); });
      r.addEventListener('securityfailure', (e) => { refused = true; setMessage(`Identification refusée${e.detail.reason ? ` : ${e.detail.reason}` : ''}.`); });
      r.addEventListener('disconnect', () => {
        rfb.current = null;
        if (dead) return;
        setCreds(null);
        setStatus('lost');
        // Une coupure passagère se répare seule ; un mot de passe refusé demande une action.
        if (isVm && !refused) timer = setTimeout(() => setAttempt((n) => n + 1), 1500);
      });
    }).catch((e) => { if (!dead) { setStatus('lost'); setMessage(e.message); } });
    return () => { dead = true; clearTimeout(timer); if (r && rfb.current === r) r.disconnect(); rfb.current = null; };
  }, [target.id, live, item?.startedAt, attempt]);

  useEffect(() => { fitRef.current = fit; if (rfb.current) applyFit(rfb.current); }, [fit]);

  useEffect(() => {
    const change = () => {
      const on = !!document.fullscreenElement;
      setFull(on);
      // Transmet aussi Échap, Alt+Tab et la touche Windows à l'invité (Chrome et Edge).
      if (on) navigator.keyboard?.lock?.().catch(() => {}); else navigator.keyboard?.unlock?.();
      rfb.current?.focus();
    };
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  if (!item) return <div className="console"><div className="console-bar"><button onClick={closeConsole}>Retour</button></div><div className="overlay"><p>Cette machine n'existe plus.</p></div></div>;
  const post = (a) => act(() => api('POST', `/vms/${item.id}/${a}`));
  const text = { connecting: 'Connexion à l\'écran…', lost: message || 'Écran déconnecté.', off: item.restarting || item.state === 'starting' ? 'Démarrage…' : item.error || 'La machine est arrêtée.' }[status];

  return (
    <div className={`console ${full ? 'full' : ''}`} ref={frame}>
      <div className="console-bar">
        {!full && <button onClick={closeConsole}>Retour</button>}
        <strong>{item.name}</strong>
        <span className="spacer" />
        <label className="inline">Affichage <select value={fit} onChange={(e) => { setFit(e.target.value); }}>
          <option value="scale">Ajusté à la fenêtre</option><option value="resize">Adapter la résolution de l'invité</option><option value="real">Taille réelle</option></select></label>
        {isVm && <button disabled={status !== 'connected'} onClick={() => { rfb.current.sendCtrlAltDel(); rfb.current.focus(); }}>Ctrl+Alt+Suppr</button>}
        {isVm && (live ? <>
          <button disabled={item.state !== 'running'} onClick={() => post('stop')}>Éteindre</button>
          <button disabled={item.state !== 'running'} onClick={() => post('restart')}>Redémarrer</button>
          <button className="danger" onClick={() => { if (full) document.exitFullscreen(); setKill(true); }}>Forcer l'arrêt</button></>
          : <button className="primary" disabled={item.state !== 'stopped' || !!item.op} onClick={() => post('start')}>Démarrer</button>)}
        <button onClick={() => (full ? document.exitFullscreen() : act(() => frame.current.requestFullscreen()))}>{full ? 'Quitter le plein écran' : 'Plein écran'}</button>
      </div>
      {live && item.error && <p className="error console-error" role="alert">{item.error}</p>}
      <div className="screen-wrap">
        <div className="screen" ref={screen} />
        {status !== 'connected' && <div className="overlay"><p role="status">{text}</p>
          {status === 'lost' && <button className="primary" onClick={() => setAttempt(attempt + 1)}>Se reconnecter</button>}</div>}
      </div>
      {creds && <Credentials types={creds} onSend={(c) => { sent.current = true; rfb.current?.sendCredentials(c); }}
        onClose={() => { setCreds(null); if (!sent.current) closeConsole(); }} />}
      {kill && <Kill vm={item} onClose={() => setKill(false)} />}
    </div>
  );
}
