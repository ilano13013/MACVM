import { useState } from 'react';
import { api, size } from './api.js';
import { Empty, Field, FormDialog, useApp } from './ui.jsx';

export const STATES = {
  stopped: 'Arrêtée', starting: 'Démarrage', running: 'En marche', stopping: 'Extinction', orphan: 'Hors de contrôle',
};
const OPS = { import: 'Importation du disque', backup: 'Sauvegarde', restore: 'Restauration', delete: 'Suppression', update: 'Modification' };
const GUESTS = { linux: 'Linux', windows: 'Windows', other: 'Autre' };

function VmForm({ vm, onClose }) {
  const { state, hardware, refresh } = useApp();
  const max = hardware?.limits;
  const [f, setF] = useState(vm ?? {
    name: '', guest: 'linux', memoryMB: Math.min(2048, max?.maxVmMemoryMB ?? 2048), cpus: Math.min(2, max?.cpus ?? 2), diskGB: 20,
    firmware: 'bios', cpuModel: 'auto', network: true, isoId: '', diskImageId: '', bootFrom: 'disk',
  });
  const set = (k, number) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : number ? e.target.valueAsNumber : e.target.value });
  const isos = state.images.filter((i) => i.kind === 'iso'), disks = state.images.filter((i) => i.kind === 'disk');
  const save = async () => {
    const { name, guest, memoryMB, cpus, diskGB, firmware, cpuModel, network, isoId, diskImageId, bootFrom } = f;
    const body = { name, memoryMB, cpus, diskGB, cpuModel, network, isoId: isoId || null, bootFrom };
    if (vm) await api('PATCH', `/vms/${vm.id}`, body);
    else await api('POST', '/vms', { ...body, guest, firmware, diskImageId: diskImageId || null });
    await refresh();
  };
  return (
    <FormDialog title={vm ? `Configurer ${vm.name}` : 'Nouvelle machine'} submit={vm ? 'Enregistrer' : 'Créer la machine'} onSubmit={save} onClose={onClose} wide>
      <Field label="Nom"><input value={f.name} onChange={set('name')} required maxLength={60} autoFocus /></Field>
      {!vm && <div className="row">
        <Field label="Système invité" hint="Détermine les périphériques virtuels.">
          <select value={f.guest} onChange={set('guest')}>{Object.entries(GUESTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field label="Micrologiciel" hint="Fixé à la création.">
          <select value={f.firmware} onChange={set('firmware')}>
            <option value="bios">BIOS</option><option value="uefi" disabled={hardware && !hardware.uefi}>UEFI</option>
          </select>
        </Field>
      </div>}
      <div className="row">
        <Field label="Mémoire (Mo)" hint={max && `Jusqu'à ${max.maxVmMemoryMB} Mo sur ce PC.`}>
          <input type="number" value={f.memoryMB} onChange={set('memoryMB', true)} min={128} max={max?.maxVmMemoryMB} required />
        </Field>
        <Field label="Processeurs" hint={max && `Jusqu'à ${max.cpus} sur ce PC.`}>
          <input type="number" value={f.cpus} onChange={set('cpus', true)} min={1} max={max?.cpus} required />
        </Field>
        <Field label="Disque (Go)" hint={vm ? 'Agrandissement seulement.' : 'Occupe l\'espace au fur et à mesure.'}>
          <input type="number" value={f.diskGB} onChange={set('diskGB', true)} min={vm?.diskGB ?? 1} max={2048} required />
        </Field>
      </div>
      {!vm && <Field label="Contenu du disque" hint="Une image disque importée est copiée ; l'original reste intact.">
        <select value={f.diskImageId} onChange={set('diskImageId')}>
          <option value="">Disque vierge</option>{disks.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
      </Field>}
      <div className="row">
        <Field label="Lecteur de CD">
          <select value={f.isoId ?? ''} onChange={set('isoId')}>
            <option value="">Vide</option>{isos.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </Field>
        <Field label="Démarrer d'abord sur">
          <select value={f.bootFrom} onChange={set('bootFrom')}><option value="disk">Le disque</option><option value="iso">Le CD</option></select>
        </Field>
      </div>
      <Field label="Modèle de processeur" hint="À changer seulement si l'invité refuse de démarrer.">
        <select value={f.cpuModel} onChange={set('cpuModel')}>
          <option value="auto">Automatique</option>{['max', 'qemu64', 'Nehalem', 'Haswell'].map((m) => <option key={m}>{m}</option>)}
        </select>
      </Field>
      <label className="check"><input type="checkbox" checked={f.network} onChange={set('network')} /> Accès à Internet (NAT)</label>
    </FormDialog>
  );
}

function DeleteVm({ vm, onClose }) {
  const { refresh } = useApp();
  const [typed, setTyped] = useState('');
  return (
    <FormDialog title={`Supprimer ${vm.name} ?`} submit="Supprimer définitivement" danger disabled={typed !== vm.name} onClose={onClose}
      onSubmit={async () => { await api('DELETE', `/vms/${vm.id}`); await refresh(); }}>
      <p>Le disque et tous ses fichiers seront effacés. Les sauvegardes existantes sont conservées.</p>
      <Field label={`Saisissez « ${vm.name} » pour confirmer`}><input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></Field>
    </FormDialog>
  );
}

function BackupVm({ vm, onClose }) {
  const { refresh } = useApp();
  const [label, setLabel] = useState('');
  return (
    <FormDialog title={`Sauvegarder ${vm.name}`} submit="Sauvegarder" onClose={onClose}
      onSubmit={async () => { await api('POST', `/vms/${vm.id}/backups`, { label }); await refresh(); }}>
      <p>Copie complète et compressée du disque et de la configuration. Environ {size(vm.diskUsed)} à lire.</p>
      <Field label="Note (facultatif)"><input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} autoFocus placeholder="Avant mise à jour" /></Field>
    </FormDialog>
  );
}

export function Kill({ vm, onClose }) {
  const { refresh } = useApp();
  return (
    <FormDialog title={`Forcer l'arrêt de ${vm.name} ?`} submit="Forcer l'arrêt" danger onClose={onClose}
      onSubmit={async () => { await api('POST', `/vms/${vm.id}/kill`); await refresh(); }}>
      <p>Comme couper le courant : le travail non enregistré dans la machine sera perdu.</p>
    </FormDialog>
  );
}

function Card({ vm, open }) {
  const { act, openConsole } = useApp();
  const idle = vm.state === 'stopped' && !vm.op;
  const post = (a) => act(() => api('POST', `/vms/${vm.id}/${a}`));
  return (
    <article className="card">
      <header>
        <div><h2>{vm.name}</h2><p className="meta">{GUESTS[vm.guest]}, {vm.cpus} processeur{vm.cpus > 1 ? 's' : ''}, {vm.memoryMB} Mo, {size(vm.diskUsed)} utilisés sur {vm.diskGB} Go</p></div>
        <span className={`state ${vm.state}`}>{vm.restarting ? 'Redémarrage' : STATES[vm.state]}</span>
      </header>
      {vm.op && <div className="op"><span>{OPS[vm.op.type]}… {vm.op.progress} %</span><progress max="100" value={vm.op.progress} aria-label={OPS[vm.op.type]} /></div>}
      {vm.error && <p className="error" role="alert">{vm.error}</p>}
      {vm.accel === 'tcg' && <p className="note">Émulation logicielle : cette machine est lente. Voir la page Matériel.</p>}
      <div className="actions">
        {['running', 'stopping'].includes(vm.state) ? <>
          <button className="primary" onClick={() => openConsole({ kind: 'vm', id: vm.id })}>Ouvrir l'écran</button>
          <button onClick={() => post('stop')} disabled={vm.state !== 'running'}>Éteindre</button>
          <button onClick={() => post('restart')} disabled={vm.state !== 'running'}>Redémarrer</button>
          <button className="danger" onClick={() => open('kill', vm)}>Forcer l'arrêt</button>
        </> : vm.state === 'orphan' ? <button className="danger" onClick={() => open('kill', vm)}>Forcer l'arrêt</button> : <>
          <button className="primary" disabled={!idle} onClick={() => act(async () => { await api('POST', `/vms/${vm.id}/start`); openConsole({ kind: 'vm', id: vm.id }); })}>Démarrer</button>
          <button disabled={!idle} onClick={() => open('edit', vm)}>Configurer</button>
          <button disabled={!idle} onClick={() => open('backup', vm)}>Sauvegarder</button>
          <button className="danger" disabled={!idle} onClick={() => open('delete', vm)}>Supprimer</button>
        </>}
      </div>
    </article>
  );
}

export default function Machines() {
  const { state } = useApp();
  const [modal, setModal] = useState(null);
  const open = (type, vm) => setModal({ type, vm });
  const close = () => setModal(null);
  const Modal = modal && { create: VmForm, edit: VmForm, delete: DeleteVm, backup: BackupVm, kill: Kill }[modal.type];
  return <>
    <div className="page-head"><h1>Machines</h1><button className="primary" onClick={() => open('create')}>Nouvelle machine</button></div>
    {state.vms.length ? state.vms.map((vm) => <Card key={vm.id} vm={vm} open={open} />)
      : <Empty title="Aucune machine pour l'instant"><p>Importez d'abord l'image d'un système sur la page Images, puis créez une machine qui l'utilise.</p></Empty>}
    {Modal && <Modal vm={modal.vm} onClose={close} />}
  </>;
}
