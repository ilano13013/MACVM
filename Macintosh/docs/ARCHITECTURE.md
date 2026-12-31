# VM macOS locale : architecture proposée

> Ce document est la proposition initiale. La plateforme réalisée se trouve dans [`VirtualMac`](../../VirtualMac/README.md) ;
> elle réutilise le script d'audit de ce dossier.

## 1. Lancer l'audit

Sur le PC Windows, dans le dossier `Macintosh` :

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Audit-Macintosh.ps1
```

`-ExecutionPolicy Bypass` ne vaut que pour cette exécution ; le réglage de Windows n'est pas modifié.
Le script ne demande pas les droits administrateur et n'écrit que `audit-report.json`.

## 2. Licence Apple

La licence de macOS Tahoe 26 précise que l'utilisateur s'engage à ne pas « install, use or run the
Apple Software on any non-Apple-branded computer, or to enable others to do so ».
Elle autorise jusqu'à deux instances virtuelles supplémentaires, sur un ordinateur Apple que l'on
possède ou contrôle, et pour des usages énumérés (dont le développement et les tests).

- **PC non Apple** : aucune configuration QEMU ne rend l'installation conforme.
- **Mac Intel sous Windows** : virtualisation prévue, sous les conditions ci-dessus.

Texte : <https://www.apple.com/legal/sla/docs/macOSTahoe.pdf> (cité d'après un extrait de recherche,
le PDF n'étant pas accessible depuis l'environnement de préparation). Ceci n'est pas un avis juridique.

## 3. Choix technique

| Option | Avis |
|---|---|
| **QEMU + WHPX sous Windows** | **Retenue**, à valider par un essai. Pas de Linux intermédiaire, affichage et son directs. |
| QEMU/KVM dans WSL2 (OSX-KVM) | Repli. KVM est l'environnement visé par OSX-KVM, mais la virtualisation est imbriquée. |
| WSM (Windows Subsystem for macOS) | À évaluer. Annonce Metal via Vulkan sous WHPX ; projet récent, tiers, non audité ici. |
| VirtualBox / VMware | Écartées : macOS n'y est pas pris en charge sur un hôte non Apple. |
| Mac d'occasion sur le réseau local | Seule voie conforme si le PC n'est pas un Apple. |

```
Raccourci -> Start-Macintosh.ps1 -> QEMU (q35, WHPX, UEFI/OVMF)
                                     |- OpenCore (chargeur)
                                     |- macos.qcow2 (disque persistant)
                                     |- réseau NAT utilisateur
                                     |- clavier et tablette USB
                                     `- affichage 1920x1080, plein écran
```

**Version de macOS.** macOS 26 est la dernière pour Intel ; macOS 27 exige une puce Apple.
Proposition : **macOS 15 Sequoia** d'abord, macOS 26 ensuite si l'essai est concluant. OSX-KVM recommande
encore macOS 14, plus ancien. Le système serait téléchargé depuis les serveurs d'Apple, jamais depuis
une image préinstallée par un tiers.

## 4. Fonctionnalités à attendre (QEMU + WHPX)

Prévisions, rien n'a encore été testé sur le PC.

| Fonction | Prévision |
|---|---|
| Interface macOS, Finder, stockage persistant | Oui, si la VM démarre |
| Internet par NAT, souris | Oui |
| Safari | Oui ; vidéo et pages lourdes lentes |
| Full HD, plein écran | Oui, sans accélération graphique |
| Clavier AZERTY | Oui ; disposition Mac « Français » ou « Français - PC » à choisir |
| Son | Incertain, OSX-KVM le signale comme peu fiable |
| Applications | Oui, sauf celles exigeant Metal ou une puce Apple |
| Sauvegarde / restauration | Oui, VM éteinte, par copie vérifiée |
| Compte Apple, iMessage, FaceTime, App Store | Connexion souvent refusée ; aucun contournement prévu |

## 5. Actions soumises à votre accord

1. Activer « Plateforme de l'hyperviseur Windows », puis redémarrer. Réversible.
2. Installer QEMU pour Windows.
3. Activer VT-x/AMD-V dans le BIOS, si nécessaire (action manuelle).

Aucune désactivation de l'intégrité de la mémoire, de Secure Boot ou de Defender n'est prévue.
Avec BitLocker, notez la clé de récupération avant tout changement dans le BIOS.

## 6. Sources

- [Licence macOS Tahoe](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf)
- [QEMU, documentation WHPX](https://www.qemu.org/docs/master/system/whpx.html)
- [OSX-KVM](https://github.com/kholia/OSX-KVM)
- [MacRumors, compatibilité de macOS 27](https://www.macrumors.com/2026/04/18/macos-27-compatibility-change/)
- [WSM, article de présentation](https://akitaonrails.com/en/2026/12/03/running-macos-apps-on-windows-and-linux/)
