import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, uploadImage } from './api.js';
import { Ctx, Field } from './ui.jsx';
import Machines from './Machines.jsx';
import { Backups, Hardware, Images, Macs } from './Pages.jsx';
import './style.css';

const Console = lazy(() => import('./Console.jsx'));
const PAGES = { machines: ['Machines', Machines], images: ['Images', Images], sauvegardes: ['Sauvegardes', Backups], mac: ['Mac', Macs], materiel: ['Matériel', Hardware] };

function Login({ onDone, initialError }) {
  const [token, setToken] = useState(''), [error, setError] = useState(initialError);
  const submit = async (e) => {
    e.preventDefault();
    try { await api('POST', '/login', { token: token.trim().split('token=').pop() }); onDone(); } catch (err) { setError(err.message); }
  };
  return (
    <main className="login"><form onSubmit={submit}><h1>VirtualMac</h1>
      <p>Ouvrez le lien d'accès affiché dans la fenêtre de VirtualMac, ou collez-le ici. Il change à chaque lancement.</p>
      <Field label="Lien d'accès"><input value={token} onChange={(e) => setToken(e.target.value)} required autoFocus autoComplete="off" /></Field>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary">Entrer</button></form></main>
  );
}

function App() {
  const [auth, setAuth] = useState('checking'), [authError, setAuthError] = useState(null);
  const [state, setState] = useState(null), [hardware, setHardware] = useState(null);
  const [page, setPage] = useState('machines'), [target, setTarget] = useState(null);
  const [toast, setToast] = useState(null), [offline, setOffline] = useState(false), [upload, setUpload] = useState(null);
  const seenFailure = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const s = await api('GET', '/state');
      setState(s); setOffline(false); setAuth('ok');
      if (s.failure && s.failure.at > seenFailure.current) { seenFailure.current = s.failure.at; setToast(s.failure.message); }
    } catch (e) {
      if (e.status === 401) setAuth('login');
      else setOffline(true);
    }
  }, []);
  const loadHardware = useCallback(async (again) => {
    try { setHardware(await api('GET', `/hardware${again ? '?refresh=1' : ''}`)); } catch (e) { setToast(e.message); }
  }, []);
  const act = useCallback(async (fn) => {
    try { await fn(); } catch (e) { setToast(e.message); }
    await refresh();
  }, [refresh]);

  useEffect(() => {
    // Le jeton est dans le fragment : il n'apparaît ni dans les requêtes ni dans les journaux.
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (token) window.history.replaceState(null, '', '/');
    (token ? api('POST', '/login', { token }).catch((e) => setAuthError(e.message)) : Promise.resolve()).then(refresh);
  }, [refresh]);
  useEffect(() => {
    if (auth !== 'ok') return undefined;
    loadHardware();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [auth, refresh, loadHardware]);
  useEffect(() => {
    if (!upload) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [!!upload]);

  if (auth === 'login') return <Login onDone={refresh} initialError={authError} />;
  if (!state) return <main className="login"><p>{offline ? 'VirtualMac ne répond pas.' : 'Chargement…'}</p></main>;

  const startUpload = (file) => {
    const { done, cancel } = uploadImage(file, (progress) => setUpload((u) => u && { ...u, progress }));
    setUpload({ name: file.name, progress: 0, cancel });
    done.catch((e) => { if (e.status !== -1) setToast(e.message); }).finally(() => { setUpload(null); refresh(); });
  };
  const ctx = { state, hardware, loadHardware, refresh, act, upload, startUpload, go: setPage, openConsole: setTarget, closeConsole: () => setTarget(null) };
  const Page = PAGES[page][1];
  const alerts = hardware?.findings.filter((f) => f.level === 'bloquant').length;
  return (
    <Ctx value={ctx}>
      {target ? <Suspense fallback={null}><Console key={target.id} target={target} /></Suspense> : (
        <div className="shell">
          <nav aria-label="Navigation principale"><p className="brand">VirtualMac</p>
            {Object.entries(PAGES).map(([k, [label]]) => <button key={k} aria-current={k === page ? 'page' : undefined} onClick={() => setPage(k)}>{label}{k === 'materiel' && alerts > 0 && <span className="badge" aria-label={`${alerts} problème(s) bloquant(s)`}>{alerts}</span>}</button>)}
          </nav>
          <main><Page /></main>
        </div>)}
      {offline && <div className="toast" role="alert">VirtualMac ne répond plus. Relancez l'application.</div>}
      {toast && !offline && <div className="toast" role="alert"><span>{toast}</span><button onClick={() => setToast(null)}>Fermer</button></div>}
    </Ctx>
  );
}

createRoot(document.getElementById('root')).render(<App />);
