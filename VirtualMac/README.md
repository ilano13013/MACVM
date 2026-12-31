# VirtualMac

Gestion de machines virtuelles dans le navigateur, entièrement en local sur Windows.
Aucun cloud, compte, abonnement ou service tiers.

## Installer et lancer (Windows 10 2004 ou plus récent, 64 bits)

1. Double-cliquez sur `Install-VirtualMac.cmd`. Le script analyse le PC, puis demande votre accord avant
   chaque installation : Node.js, Python et QEMU (par winget), composants du projet, accélération WHPX.
2. Double-cliquez sur `Start-VirtualMac.cmd`. Le navigateur s'ouvre sur votre lien d'accès personnel.

**Sans droits administrateur ?** Si l'installation demande un mot de passe administrateur que vous n'avez pas,
double-cliquez plutôt sur `Install-VirtualMac-SansAdmin.cmd`. Node.js, Python et QEMU sont alors installés dans
votre dossier utilisateur (par [Scoop](https://scoop.sh)), sans jamais demander l'administrateur. Seule
l'accélération WHPX reste indisponible ainsi : les machines fonctionnent, mais lentement. Une personne
administratrice peut l'activer plus tard (voir la fin du script).
3. Page **Images** : importez un système (ISO ou disque). Page **Machines** : créez la machine et démarrez-la.

Pour quitter, faites Ctrl+C dans la fenêtre de VirtualMac : les machines s'éteignent proprement. Fermer la fenêtre
avec la croix laisse trop peu de temps à Windows ; une machine restée active est signalée au lancement suivant.

## Et macOS ?

La licence de macOS n'autorise son exécution que sur un ordinateur de marque Apple. Sur un PC d'une autre marque,
VirtualMac ne propose donc pas macOS en local. La page **Mac** affiche à la place le véritable macOS d'un Mac
qui vous appartient, ou d'une machine virtuelle exécutée par ce Mac.

| Sur le Mac | Ce que VirtualMac sait faire |
|---|---|
| macOS du Mac lui-même | Écran, clavier, souris |
| Machine virtuelle [Tart](https://tart.run) (puce Apple) | Idem, plus démarrage, arrêt et adresse automatique |
| Autre machine virtuelle (UTM, etc.) | Écran, en indiquant l'adresse de la machine ; démarrage depuis le Mac |

La connexion passe par un tunnel SSH par clé. Les mots de passe macOS sont demandés à chaque connexion et jamais
enregistrés. La création, les réglages et les sauvegardes d'une machine macOS se font sur le Mac. Vérifiez que la
licence de Tart convient à votre usage.

## Fonctionnement

```
Navigateur (React + noVNC)
   │  http et WebSocket, 127.0.0.1:8006 uniquement
Node.js ── session, contrôle d'hôte et d'origine
   ├─ QMP sur l'entrée/sortie standard ──► QEMU (WHPX, sinon émulation) ── disque QCOW2, NAT
   ├─ websockify (127.0.0.1, jetons) ────► écran VNC de QEMU (127.0.0.1, mot de passe par démarrage)
   └─ websockify ──► tunnel SSH ─────────► Partage d'écran du Mac
```

- **Moteur.** Au lancement, une machine vide est réellement démarrée avec WHPX. En cas d'échec, l'émulation
  logicielle prend le relais et la page **Matériel** explique pourquoi.
- **Données.** Tout est dans `data/` : `vms/`, `images/`, `backups/`. Une sauvegarde est une copie complète, machine éteinte.
- **Réseau.** L'invité accède à Internet et au réseau local ; rien ne peut entrer vers lui. Comme avec tout NAT QEMU,
  il peut joindre les services locaux du PC à l'adresse `10.0.2.2`. Décochez l'accès Internet pour un système douteux.
- **Clavier.** Les touches sont transmises par position : choisissez la disposition française *dans l'invité*.
  En plein écran, Chrome et Edge transmettent aussi Alt+Tab et Échap (maintenez Échap pour sortir).

## Limites

- Pas d'accélération 3D, de son, de presse-papiers partagé ni d'USB physique.
- « Adapter la résolution de l'invité » n'agit que si le bureau invité le gère ; sinon l'image reste ajustée à la fenêtre.
- Windows 11 invité exige un TPM et Secure Boot, qui ne sont pas fournis.
- WHPX n'a pas pu être testé pendant le développement (voir ci-dessous). Si un invité refuse de démarrer,
  changez « Modèle de processeur » dans sa configuration.

## Tests

`npm test` lance les tests avec les vrais QEMU, websockify et OpenSSH.

| Vérifié sous Linux | Non vérifié |
|---|---|
| Ubuntu 24.04 piloté depuis le navigateur, en émulation logicielle | Exécution sur Windows, WHPX |
| Arrêt, redémarrage, Internet, persistance, sauvegarde, restauration | Script d'installation (syntaxe et détection seulement) |
| Module Mac face à un vrai serveur SSH et un faux Partage d'écran | Vrai Mac, vrai Tart |

## Réglages avancés (variables d'environnement)

`VIRTUALMAC_PORT` (8006), `VIRTUALMAC_DATA` (dossier des données), `VIRTUALMAC_QEMU_DIR`, `VIRTUALMAC_PYTHON`,
`VIRTUALMAC_SSH_CONFIG`, `VIRTUALMAC_TOKEN` (jeton fixe), `VIRTUALMAC_NO_BROWSER`.
Ne lancez jamais deux instances sur le même dossier de données.
