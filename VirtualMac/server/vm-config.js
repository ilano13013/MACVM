import path from 'node:path';
import { findUefi, hostLimits } from './config.js';
import { UserError } from './util.js';

export const GUESTS = ['linux', 'windows', 'other'];
export const CPU_MODELS = ['auto', 'max', 'qemu64', 'Nehalem', 'Haswell'];

const int = (v, min, max, label) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new UserError(`${label} : valeur attendue entre ${min} et ${max}.`);
  return v;
};
const oneOf = (v, list, label) => {
  if (!list.includes(v)) throw new UserError(`${label} : valeur inconnue.`);
  return v;
};

/** Valide et complète la configuration ; tout champ inattendu est ignoré. */
export function validateConfig(input, current = {}) {
  const v = {
    guest: 'linux', memoryMB: 2048, cpus: 2, diskGB: 20, firmware: 'bios', cpuModel: 'auto',
    network: true, isoId: null, bootFrom: 'disk', ...current, ...input,
  };
  const limits = hostLimits();
  const name = String(v.name ?? '').trim();
  if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) throw new UserError('Nom : entre 1 et 60 caractères.');
  if (current.diskGB && v.diskGB < current.diskGB) throw new UserError('Le disque ne peut qu\'être agrandi : le réduire détruirait des données.');
  if (v.firmware === 'uefi' && !findUefi()) throw new UserError('Micrologiciel UEFI introuvable dans l\'installation de QEMU.');
  return {
    name,
    guest: oneOf(v.guest, GUESTS, 'Système invité'),
    memoryMB: int(v.memoryMB, 128, limits.maxVmMemoryMB, 'Mémoire (Mo)'),
    cpus: int(v.cpus, 1, limits.cpus, 'Processeurs'),
    diskGB: int(v.diskGB, 1, 2048, 'Disque (Go)'),
    firmware: oneOf(v.firmware, ['bios', 'uefi'], 'Micrologiciel'),
    cpuModel: oneOf(v.cpuModel, CPU_MODELS, 'Modèle de processeur'),
    network: v.network === true,
    isoId: v.isoId || null,
    bootFrom: oneOf(v.bootFrom, ['disk', 'iso'], 'Démarrage'),
  };
}

/** Construit la ligne de commande QEMU. Fonction pure (hors chemins fournis). */
export function qemuArgs(vm, { dir, accel, isoPath, uefi }) {
  const linux = vm.guest === 'linux';
  // Le JSON évite tout problème d'échappement avec les chemins Windows et les virgules.
  const file = (node, driver, filename, readOnly = false) => ['-blockdev', JSON.stringify({
    driver, 'node-name': node, 'read-only': readOnly, file: { driver: 'file', filename, 'read-only': readOnly },
  })];
  const args = ['-no-user-config', '-nodefaults', '-name', `virtualmac-${vm.id}`];

  let machine = 'q35';
  if (vm.firmware === 'uefi') {
    args.push(...file('fw-code', 'raw', uefi.code, true), ...file('fw-vars', 'raw', path.join(dir, 'efi-vars.fd')));
    machine += ',pflash0=fw-code,pflash1=fw-vars';
  }
  args.push('-machine', machine, '-accel', accel === 'tcg' ? 'tcg,thread=multi' : accel);

  // WHPX : on garde le modèle par défaut de QEMU, conformément à sa documentation.
  const auto = { kvm: 'host', hvf: 'host', tcg: 'max' }[accel];
  const cpu = vm.cpuModel === 'auto' ? auto : vm.cpuModel;
  if (cpu) args.push('-cpu', cpu);
  args.push('-smp', `cores=${vm.cpus},sockets=1,threads=1`, '-m', `${vm.memoryMB}M`);
  args.push('-rtc', `base=${vm.guest === 'windows' ? 'localtime' : 'utc'}`);

  const isoFirst = vm.bootFrom === 'iso' && isoPath;
  args.push(...file('disk0', 'qcow2', path.join(dir, 'disk.qcow2')),
    '-device', `${linux ? 'virtio-blk-pci' : 'ide-hd,bus=ide.0'},drive=disk0,bootindex=${isoFirst ? 2 : 1}`);
  if (isoPath) args.push(...file('cd0', 'raw', isoPath, true), '-device', `ide-cd,bus=ide.1,drive=cd0,bootindex=${isoFirst ? 1 : 2}`);

  // NAT utilisateur : accès sortant, aucune connexion entrante depuis le réseau.
  args.push('-nic', vm.network ? `user,model=${linux ? 'virtio-net-pci' : 'e1000e'}` : 'none');
  // La tablette USB donne une position absolue : la souris reste alignée avec le navigateur.
  args.push('-device', 'qemu-xhci', '-device', 'usb-tablet');
  if (linux) args.push('-device', 'virtio-rng-pci');
  args.push('-device', linux ? 'virtio-vga' : 'VGA');
  args.push('-display', 'none', '-vnc', '127.0.0.1:0,to=199,password=on', '-qmp', 'stdio');
  return args;
}
