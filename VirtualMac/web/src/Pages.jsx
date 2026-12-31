import { useEffect, useRef, useState } from 'react';
import { api, date, size } from './api.js';
import { Empty, Field, FormDialog, useApp } from './ui.jsx';

export function Images() {
  const { state, refresh, act, upload, startUpload } = useApp();
  const input = useRef();
  const [target, setTarget] = useState(null);
  return <>
    <div className="page-head"><h1>Images</h1>
      <button className="primary" disabled={!!upload} onClick={() => input.current.click()}>Importer une image</button>
      <input ref={input} type="file" hidden accept=".iso,.qcow2,.img,.raw,.vdi,.vhdx" onChange={(e) => { if (e.target.files[0]) startUpload(e.target.files[0]); e.target.value = ''; }} />
    </div>
    <p className="lead">Installateurs (ISO) et disques prêts à l'emploi (QCOW2, IMG, RAW, VDI, VHDX). VirtualMac n'en fournit aucun : importez uniquement des systèmes dont vous respectez la licence.</p>
    {upload && <div className="card op"><span>Importation de {upload.name}… {upload.progress} %</span><progress max="100" value={upload.progress} aria-label="Importation" /><button onClick={upload.cancel}>Annuler</button></div>}
    {state.images.length ? <div className="scroll"><table>
      <thead><tr><th>Nom</th><th>Type</th><th>Taille</th><th>Ajoutée</th><th /></tr></thead>
      <tbody>{state.images.map((i) => <tr key={i.id}>
        <td>{i.name}</td><td>{i.kind === 'iso' ? 'Installateur (CD)' : `Disque ${i.format.toUpperCase()}`}</td><td>{size(i.size)}</td><td>{date(i.addedAt)}</td>
        <td><button className="danger" onClick={() => setTarget(i)}>Supprimer</button></td></tr>)}</tbody>
    </table></div> : !upload && <Empty title="Aucune image importée"><p>Téléchargez une image depuis le site officiel d'un système libre, comme Debian ou Ubuntu, puis importez-la ici.</p></Empty>}
    {target && <FormDialog title={`Supprimer ${target.name} ?`} submit="Supprimer" danger onClose={() => setTarget(null)}
      onSubmit={async () => { await api('DELETE', `/images/${target.id}`); await refresh(); }}><p>Les machines déjà créées à partir d'un disque importé ne sont pas touchées.</p></FormDialog>}
  </>;
}

export function Backups() {
  const { state, refresh, go } = useApp();
  const [modal, setModal] = useState(null);
  const b = modal?.b, close = () => setModal(null);
  return <>
    <div className="page-head"><h1>Sauvegardes</h1></div>
    <p className="lead">Pour en créer une, éteignez la machine puis choisissez « Sauvegarder » sur la page Machines.</p>
    {state.backups.length ? <div className="scroll"><table>
      <thead><tr><th>Machine</th><th>Note</th><th>Date</th><th>Taille</th><th /></tr></thead>
      <tbody>{state.backups.map((x) => <tr key={x.id}>
        <td>{x.vm.name}{!x.vmExists && <small> (supprimée)</small>}</td><td>{x.label || '–'}</td><td>{date(x.createdAt)}</td><td>{size(x.size)}</td>
        <td className="cell-actions"><button onClick={() => setModal({ type: 'restore', b: x })}>Restaurer</button><button className="danger" onClick={() => setModal({ type: 'delete', b: x })}>Supprimer</button></td></tr>)}</tbody>
    </table></div> : <Empty title="Aucune sauvegarde"><p>Une sauvegarde contient tout le disque de la machine et sa configuration.</p></Empty>}
    {modal?.type === 'restore' && <FormDialog title={`Restaurer ${b.vm.name} ?`} submit="Restaurer" danger={b.vmExists} onClose={close}
      onSubmit={async () => { await api('POST', `/backups/${b.id}/restore`); await refresh(); go('machines'); }}>
      <p>{b.vmExists ? `Le disque actuel sera remplacé par celui du ${date(b.createdAt)}. Tout ce qui a changé depuis sera perdu.` : 'La machine supprimée sera recréée à l\'identique.'}</p></FormDialog>}
    {modal?.type === 'delete' && <FormDialog title="Supprimer cette sauvegarde ?" submit="Supprimer" danger onClose={close}
      onSubmit={async () => { await api('DELETE', `/backups/${b.id}`); await refresh(); }}><p>{b.vmExists ? 'La machine elle-même n\'est pas touchée.' : 'La machine d\'origine n\'existe plus : ses données seront définitivement perdues.'}</p></FormDialog>}
  </>;
}

function MacForm({ mac, onClose }) {
  const { refresh } = useApp();
  const [f, setF] = useState(mac ?? { name: '', host: '', user: '', sshPort: 22, target: '127.0.0.1', vncPort: 5900, tartVm: '' });
  const set = (k, number) => (e) => setF({ ...f, [k]: number ? e.target.valueAsNumber : e.target.value });
  return (
    <FormDialog title={mac ? `Modifier ${mac.name}` : 'Ajouter un Mac'} submit={mac ? 'Enregistrer' : 'Ajouter'} onClose={onClose} wide
      onSubmit={async () => { await api(mac ? 'PUT' : 'POST', `/remotes${mac ? `/${mac.id}` : ''}`, f); await refresh(); }}>
      <Field label="Nom"><input value={f.name} onChange={set('name')} required maxLength={60} autoFocus /></Field>
      <div className="row">
        <Field label="Adresse du Mac"><input value={f.host} onChange={set('host')} required placeholder="mac-mini.local" /></Field>
        <Field label="Utilisateur SSH"><input value={f.user} onChange={set('user')} required /></Field>
        <Field label="Port SSH"><input type="number" value={f.sshPort} onChange={set('sshPort', true)} min={1} max={65535} required /></Field>
      </div>
      <Field label="Machine Tart (facultatif)" hint="Nom donné par « tart list ». Permet de la démarrer et de l'arrêter d'ici ; son adresse est trouvée automatiquement.">
        <input value={f.tartVm} onChange={set('tartVm')} /></Field>
      <div className="row">
        <Field label="Adresse de l'écran, vue du Mac" hint={f.tartVm ? 'Ignorée avec Tart.' : '127.0.0.1 pour le Mac lui-même, ou l\'adresse de sa machine virtuelle.'}>
          <input value={f.target} onChange={set('target')} disabled={!!f.tartVm} required /></Field>
        <Field label="Port de l'écran"><input type="number" value={f.vncPort} onChange={set('vncPort', true)} min={1} max={65535} required /></Field>
      </div>
    </FormDialog>
  );
}

function Mac({ mac, open }) {
  const { act, openConsole } = useApp();
  const [busy, setBusy] = useState(null), [info, setInfo] = useState(null);
  const run = (label, fn) => async () => { setBusy(label); await act(fn); setBusy(null); };
  const inspect = async () => setInfo(await api('POST', `/remotes/${mac.id}/inspect`));
  const power = (a) => async () => { await api('POST', `/remotes/${mac.id}/power/${a}`); await inspect(); };
  return (
    <article className="card">
      <header><div><h2>{mac.name}</h2><p className="meta">{mac.user}@{mac.host}{mac.tartVm && `, machine Tart ${mac.tartVm}`}</p></div>
        <span className={`state ${mac.state === 'connected' ? 'running' : 'stopped'}`}>{mac.state === 'connected' ? 'Connecté' : mac.state === 'connecting' ? 'Connexion' : 'Déconnecté'}</span></header>
      {mac.error && <p className="error" role="alert">{mac.error}</p>}
      {info && <p className="note">macOS {info.version}, modèle {info.model} ({info.arch}){info.tart && `, machine Tart : ${info.tart === 'running' ? 'en marche' : 'arrêtée'}`}</p>}
      <div className="actions">
        <button className="primary" disabled={!!busy} onClick={run('connect', async () => { await api('POST', `/remotes/${mac.id}/connect`); openConsole({ kind: 'remote', id: mac.id }); })}>{busy === 'connect' ? 'Connexion…' : 'Ouvrir l\'écran'}</button>
        <button disabled={!!busy} onClick={run('inspect', inspect)}>{busy === 'inspect' ? 'Vérification…' : 'Vérifier'}</button>
        {mac.tartVm && <><button disabled={!!busy} onClick={run('start', power('start'))}>Démarrer la machine</button><button disabled={!!busy} onClick={run('stop', power('stop'))}>Arrêter la machine</button></>}
        {mac.state === 'connected' && <button onClick={run('off', () => api('POST', `/remotes/${mac.id}/disconnect`))}>Déconnecter</button>}
        <button disabled={!!busy} onClick={() => open('edit', mac)}>Modifier</button>
        <button className="danger" disabled={!!busy} onClick={() => open('delete', mac)}>Retirer</button>
      </div>
    </article>
  );
}

export function Macs() {
  const { state, refresh } = useApp();
  const [modal, setModal] = useState(null);
  const close = () => setModal(null);
  return <>
    <div className="page-head"><h1>Mac</h1><button className="primary" onClick={() => setModal({ type: 'edit' })}>Ajouter un Mac</button></div>
    <p className="lead">Affiche un macOS exécuté sur un ordinateur Apple qui vous appartient, ou dans une machine virtuelle de ce Mac. La connexion passe par un tunnel SSH chiffré.</p>
    {state.remotes.map((m) => <Mac key={m.id} mac={m} open={(type, mac) => setModal({ type, mac })} />)}
    <section className="help"><h2>Préparer le Mac</h2><ol>
      <li>Dans Réglages Système, Général, Partage : activez « Session à distance » et « Partage d'écran ». Pour une machine virtuelle, activez « Partage d'écran » à l'intérieur de celle-ci.</li>
      <li>Ajoutez la clé publique SSH de ce PC au fichier <code>~/.ssh/authorized_keys</code> du Mac.</li>
      <li>Connectez-vous une première fois avec <code>ssh utilisateur@adresse</code> dans un terminal, pour approuver l'identité du Mac.</li>
    </ol></section>
    {modal?.type === 'edit' && <MacForm mac={modal.mac} onClose={close} />}
    {modal?.type === 'delete' && <FormDialog title={`Retirer ${modal.mac.name} ?`} submit="Retirer" danger onClose={close}
      onSubmit={async () => { await api('DELETE', `/remotes/${modal.mac.id}`); await refresh(); }}><p>Seule la connexion est oubliée. Rien n'est modifié sur le Mac.</p></FormDialog>}
  </>;
}

const LEVELS = { ok: 'Compatible', attention: 'Attention', bloquant: 'Bloquant', incompatible: 'Incompatible' };
export function Hardware() {
  const { hardware: h, loadHardware } = useApp();
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!h) loadHardware(); }, []);
  return <>
    <div className="page-head"><h1>Matériel</h1><button disabled={busy} onClick={async () => { setBusy(true); await loadHardware(true); setBusy(false); }}>{busy ? 'Analyse…' : 'Analyser à nouveau'}</button></div>
    {!h ? <p className="lead">Analyse en cours…</p> : <>
      <dl className="specs"><div><dt>Système</dt><dd>{h.os}</dd></div><div><dt>Processeur</dt><dd>{h.cpu} ({h.limits.cpus} threads)</dd></div>
        <div><dt>Mémoire</dt><dd>{Math.round(h.memoryMB / 1024)} Go</dd></div>{h.gpus.length > 0 && <div><dt>Graphismes</dt><dd>{h.gpus.join(', ')}</dd></div>}
        <div><dt>Moteur choisi</dt><dd>{h.accel.label ?? 'aucun'}</dd></div></dl>
      <ul className="findings">{h.findings.map((f) => <li key={f.topic}><span className={`level ${f.level}`}>{LEVELS[f.level]}</span><div><h2>{f.topic}</h2><p>{f.text}</p></div></li>)}</ul>
    </>}
  </>;
}
