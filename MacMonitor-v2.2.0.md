# MacMonitor — Guide utilisateur v2.2.0

**Date :** 2026-12-04  
**Version :** 2.2.0

---

## Présentation

MacMonitor est une application macOS qui vit dans la barre de menu. Elle affiche en temps réel la charge CPU, la pression mémoire et permet de gérer les processus (fermer, suspendre, reprendre), d'empêcher la mise en veille (Caféinate), et propose des profils Focus pour libérer des ressources avant une opération intensive (génération LLM locale, rendu vidéo, compilation…).

> **Nouveau en 2.2.0 :** onglet [Debloat](#onglet-debloat) : désactivation des services Apple inutiles (mac-os-debloat), confirmation par Touch ID, et [Mode LLM](#mode-llm--fermer-les-apps-inutiles) qui ferme les apps inutiles (navigateurs, messageries, Insync…) avant un calcul. Journal des actions dans `~/Library/Logs/mac-monitor/macmonitor.log`.
>
> **Nouveau en 2.1.0 :** [Caféinate](#caféinate) (empêche la mise en veille) et [alerte de pression mémoire](#pression-mémoire) (notification + bip système avant qu'une app ne soit tuée ou que le système gèle). Le menu contextuel clic-droit a été supprimé : toutes les actions vivent désormais dans le panneau.

---

## Installation

1. Cloner ou télécharger le projet.
2. `npm install` dans le dossier du projet.
3. `npm start` pour lancer en développement.
4. `npm run dist` pour produire un `.app` dans `dist/`.

L'application se lance automatiquement à chaque connexion (configuré via `app.setLoginItemSettings`).

---

## Interface

### Icône menubar

L'icône affiche deux barres verticales colorées :
- **Barre gauche** : charge CPU globale — vert (< 40 %) → orange (40–70 %) → rouge (> 70 %)
- **Barre droite** : **pression mémoire** (pas le % de RAM brut) — remplissage au tiers/deux tiers/plein et couleur verte/orange/rouge selon Normale / Attention / Critique. Voir [Pression mémoire](#pression-mémoire).

Deux pastilles optionnelles apparaissent aux coins de l'icône :
- **Jaune, en haut à droite** : le mode [Caféinate](#caféinate) est actif.
- (la barre RAM passe entièrement rouge en cas de pression mémoire critique — pas besoin de pastille séparée)

Le tooltip affiche : `MacMonitor  CPU: 42%  RAM: 61%`, complété par `☕ éveillé` et/ou `🔴 mémoire critique` selon l'état.

| Action | Résultat |
|---|---|
| **Clic gauche** | Ouvre / ferme le panneau principal |
| **Clic droit** | Ouvre / ferme le panneau principal (identique au clic gauche) |

---

## Panneau principal

Le panneau s'ouvre sous l'icône. Il se ferme automatiquement en cliquant en dehors.

### Barre d'en-tête

Deux jauges horizontales, mises à jour chaque seconde :
- **CPU** : % de charge globale.
- **RAM** : affiche la **pression mémoire** (Normale / Attention / Critique), pas le % brut — voir [Pression mémoire](#pression-mémoire). Un anneau orange/rouge apparaît autour de la jauge en cas d'attention/criticité, et pulse en rouge si critique.

Si un profil Focus est actif, une pastille bleue `⚡ NomDuProfil ✕` apparaît à droite — cliquer sur ✕ désactive le profil et restaure les applications.

Bouton **☕** à l'extrême droite : voir [Caféinate](#caféinate).

---

### Onglet Aperçu

Quatre tuiles : CPU %, RAM %, RAM utilisée, RAM libre (les chiffres bruts, pour référence).

Carte **Pression mémoire** : niveau Normale / Attention / Critique avec point coloré — voir [Pression mémoire](#pression-mémoire).

Section **Mode Focus** : affiche le profil actif (apps fermées, daemons suspendus) et des boutons pour activer les profils disponibles, ou désactiver le profil en cours.

---

### Onglet Processus

Liste de tous les processus en cours, triable et filtrable.

**Filtres de catégorie :**
- **Tous** — tous les processus visibles
- **Apps** — applications avec interface graphique (dock ou barre de menu)
- **Agents** — daemons LaunchAgent de l'utilisateur (`com.apple.*`, etc.)

**Tri :** RAM (défaut), CPU, Nom.

**Recherche :** champ texte pour filtrer par nom de processus.

**Actions par ligne** (visibles au survol) :

| Bouton | Action |
|---|---|
| **⏸** | Suspend le processus (SIGSTOP) — reste en mémoire, ne consomme plus de CPU |
| **▶** | Reprend un processus suspendu (SIGCONT) |
| **⊗** | Ferme le processus (SIGTERM, ou `launchctl bootout` pour les agents) |

Les processus appartenant à root sont affichés en grisé — les boutons d'action sont désactivés.

> **Note :** suspendre un processus libère du CPU sans libérer la RAM. Fermer un processus libère les deux.

---

### Onglet Focus

Gestion des profils Focus. Un profil définit une liste d'**apps à fermer** et de **daemons à suspendre** lors d'une opération intensive.

#### Créer un profil

1. Cliquer sur **+ Créer**.
2. Saisir un nom (ex. `LLM local`).
3. Lister les apps à fermer, une par ligne (ex. `Safari`, `Slack`).
4. Lister les daemons à suspendre par leur label launchctl, un par ligne (ex. `com.apple.suggestd`).
5. Cliquer **Sauvegarder**.

#### Modifier / Supprimer

Cliquer sur ✏️ à droite d'un profil pour ouvrir l'éditeur. Le bouton **Supprimer** apparaît en bas à gauche.

#### Activer / Désactiver un profil

- Cliquer **⚡ Activer** sur la carte du profil.
- Seules les apps **effectivement ouvertes** au moment de l'activation sont fermées — les autres sont ignorées.
- Le scheduler automatique (horaires, seuils CPU/RAM, règles cycliques) est **mis en pause** pendant toute la durée du profil Focus.
- **Aucun redémarrage automatique ne peut survenir pendant un Focus.** Depuis la v2.0.1, les redémarrages différés déjà programmés (par un seuil CPU/RAM ou une règle cyclique juste avant l'activation) sont **annulés** au démarrage du profil. Une app fermée pour libérer des ressources ne se relance donc plus toute seule en pleine session intensive.
- Cliquer **Désactiver** (ou ✕ dans l'en-tête) pour restaurer les apps et relancer le scheduler. La surveillance des seuils CPU/RAM repart à zéro.

#### Daemons macOS recommandés

Ces daemons LaunchAgent peuvent être ajoutés aux profils Focus. Ils se trouvent dans `/System/Library/LaunchAgents/` et sont relancés automatiquement lors de la désactivation :

| Label | Rôle | RAM libérée |
|---|---|---|
| `com.apple.corespotlightd` | Indexation Spotlight | ~92 MB |
| `com.apple.suggestd` | Suggestions Siri | ~38 MB |
| `com.apple.duetexpertd` | Intelligence Siri | ~33 MB |
| `com.apple.photoanalysisd` | Analyse ML photos | ~32 MB |
| `com.apple.mediaanalysisd` | Analyse ML médias | ~26 MB |
| `com.apple.intelligencecontextd` | Apple Intelligence | ~26 MB |
| `com.apple.naturallanguaged` | NLP système | ~19 MB |

---

### Onglet Planning

Affiche les règles du scheduler actif (horaires, cycles, seuils) et le statut Time Machine (dernière sauvegarde, prochaine purge).

- **Purger les snapshots (Touch ID)** — déclenche une purge manuelle des snapshots locaux Time Machine.
- **Modifier schedule.json →** — ouvre le fichier de configuration dans l'éditeur par défaut.

---

### Onglet Debloat

Libère de la mémoire avant une opération intensive (LLM local, rendu vidéo) en coupant les services Apple inutiles et en fermant les apps inutiles. S'appuie sur [mac-os-debloat](https://github.com/OleksandrKrupko/mac-os-debloat) 0.14.1, embarqué dans l'app.

En haut de l'onglet, une **zone de résultat** affiche la sortie de la dernière action (aperçu, application, fermeture).

#### État des services

Nombre de services désactivés, services actifs, estimation de RAM récupérable (indicative et très optimiste : elle compte tous les services, pas leur consommation réelle), Spotlight, SIP, démon de redémarrage. **Actualiser l'état** relit tout.

Avec SIP activé (recommandé), environ 155 services sur 279 peuvent être désactivés : macOS relance les autres en quelques secondes. Ne désactivez pas SIP pour aller plus loin.

#### Niveaux

| Niveau | Effet | Ce que vous perdez |
|---|---|---|
| **Télémétrie** | Analyses, rapports de crash, publicités Apple, Biome | Rien d'utilisable |
| **Équilibré** | Télémétrie + Siri, Apple Intelligence, iMessage/FaceTime/Continuité, Famille, Actualités/Bourse/Météo | Aussi : `fskitd` (disques externes tiers, ex. SanDisk), aperçus du Finder, rapports de crash |
| **Total** | Tous les services du catalogue **et fermeture des apps inutiles** (voir Mode LLM) | Connexion iCloud, achats App Store, installation des mises à jour macOS, Safari, Photos, Mail, Maps, Time Machine, impression |
| **Restaurer** | Revient à l'état d'avant la dernière application | — |
| **Tout réactiver** | Réactive tous les services, retire le démon de redémarrage | — |

- **Aperçu** (`--dry-run`) montre ce qui changerait, sans droits ni modification.
- **Appliquer** affiche une confirmation (pour Total : liste des apps qui seront fermées et case à cocher obligatoire), puis demande Touch ID ou le mot de passe.
- Au premier Appliquer, debloat installe un démon dans `/Library/LaunchDaemons` qui réapplique les désactivations à chaque démarrage. **Tout réactiver** le retire.

#### Touch ID

Sans configuration, chaque application demande le **mot de passe administrateur**. Pour utiliser Touch ID :

1. Carte **Touch ID** → **Activer** (mot de passe demandé une seule fois).
2. MacMonitor installe une copie du script appartenant à root (`/Library/PrivilegedHelperTools/macmonitor-debloat`) et une règle `/etc/sudoers.d/macmonitor-debloat` limitée à des commandes exactes : les 5 niveaux et l'arrêt/relance du démon d'Insync.
3. Ensuite, chaque niveau se confirme au doigt.

Après une mise à jour de MacMonitor, la carte peut afficher **« à mettre à jour »** : cliquer **Réactiver**. **Désactiver** retire la copie et la règle.

> Compromis : un processus de votre session peut lancer ces commandes exactes sans Touch ID. Toutes sont réversibles (Restaurer, Tout réactiver).

#### Mode LLM : fermer les apps inutiles

La carte **Mode LLM** liste les apps ouvertes, avec une case **Fermer** :

- **cochée** : l'app sera fermée par **Fermer** et par **Total** (pré-cochée pour les apps inutiles : navigateurs, messageries, Insync, Réglages Système…) ;
- **décochée** : l'app est gardée (par défaut : VS Code, Cursor, terminaux, Claude, oMLX, LM Studio, Ollama, Tailscale, Moniteur d'activité) ;
- **Finder** et **MacMonitor** sont toujours gardés (case verrouillée).

Chaque clic est enregistré dans `schedule.json` (`llmKeepApps`).

La fermeture est **douce**, comme « Quitter » dans le Dock : une app avec un document non enregistré pose sa question et reste ouverte (le résultat le signale). Jamais de fermeture forcée. Aucune autorisation « Automatisation » n'est nécessaire.

- **Démon d'Insync** : `isdaemon` (root, relancé en permanence par launchd) est arrêté avec Insync. La synchronisation Google Drive reprend avec **Rouvrir**, à la fermeture de MacMonitor ou au redémarrage du Mac.
- Tant que le mode LLM dure, le **planificateur ne rouvre aucune app** (ouverture planifiée d'Insync, redémarrage après seuil CPU/RAM ou cycle).
- **Rouvrir** relance les démons puis les apps fermées, et réactive le planificateur.

---

### Pied de panneau

Toujours visible en bas du panneau, quel que soit l'onglet actif :

| Bouton | Action |
|---|---|
| **Moniteur d'activité** | Ouvre l'app macOS Moniteur d'activité |
| **Quitter** | Ferme MacMonitor |

---

## Caféinate

Empêche l'écran et le système de s'endormir (équivalent de `caffeinate -di`), utile pendant un rendu, un transfert ou une présentation.

- **Activer/désactiver** : bouton ☕ dans l'en-tête du panneau.
- **Visuel** : bouton jaune allumé (panneau) + pastille jaune en haut à droite de l'icône menubar + `☕ éveillé` dans le tooltip, tant que c'est actif.
- Implémenté via `powerSaveBlocker` d'Electron — pas de processus externe, se désactive automatiquement à la fermeture de l'app.

---

## Pression mémoire

Le % de RAM utilisée est trompeur sur macOS : le système compresse et met en cache agressivement, donc un taux élevé n'indique pas forcément un risque. MacMonitor lit à la place `kern.memorystatus_vm_pressure_level`, l'indicateur que macOS utilise lui-même en interne :

| Niveau | Signification |
|---|---|
| **Normale** | RAM disponible, rien à signaler |
| **Attention** | Compression/swap actifs — surveiller |
| **Critique** | L'OS commence à tuer des processus — gel ou crash imminent si ça persiste |

**Où le voir :**
- Jauge RAM de l'en-tête (toujours visible)
- Barre droite de l'icône menubar
- Carte « Pression mémoire » dans l'onglet Aperçu

**Alerte en cas de criticité** : notification macOS + bip système (`shell.beep()`, audible même en mode Ne pas déranger) + anneau pulsant rouge sur la jauge. Une seule alerte toutes les 3 minutes maximum, pour éviter le spam.

**Configuration** (`schedule.json`) :
```jsonc
"memoryPressureAlert": { "enabled": true }
```
Passer `enabled` à `false` pour désactiver la notification et le bip (les indicateurs visuels restent actifs).

---

## Fichier de configuration — schedule.json

Situé dans `~/Library/Application Support/mac-monitor/schedule.json` (copié depuis le dossier de l'app au premier démarrage).

### Structure complète

```jsonc
{
  "intervalSeconds": 30,          // Fréquence du scheduler (min 10s)

  "schedules": [                  // Ouverture/fermeture à heure fixe
    { "app": "Insync", "action": "open",  "time": "08:00" },
    { "app": "Insync", "action": "close", "time": "22:00" }
  ],

  "cycleRules": [                 // Redémarrage cyclique d'une app
    { "app": "Insync", "everyMinutes": 60, "restartAfterMinutes": 2 }
  ],

  "cpuThreshold": {               // Redémarrage si CPU > seuil
    "pct": 80,
    "app": "Insync",
    "restartAfterMinutes": 5
  },

  "ramThreshold": {               // Redémarrage si RAM totale > seuil
    "mb": 14000,
    "app": "Insync",
    "restartAfterMinutes": 10
  },

  "timemachinePurge": {           // Purge snapshots TM (nécessite Touch ID)
    "enabled": true,
    "time": "13:00",
    "reclaimBytes": 100000000000,
    "urgency": 4
  },

  "timemachineAlert": {           // Alerte si sauvegarde TM trop ancienne
    "enabled": true,
    "maxAgeDays": 2
  },

  "memoryPressureAlert": {        // Notification + bip si pression mémoire critique
    "enabled": true
  },

  "focusProfiles": {              // Profils Focus (éditables dans le panneau)
    "LLM local": {
      "apps": ["Safari", "Slack", "Spotify"],
      "daemons": [
        "com.apple.suggestd",
        "com.apple.photoanalysisd",
        "com.apple.mediaanalysisd",
        "com.apple.corespotlightd",
        "com.apple.intelligencecontextd",
        "com.apple.naturallanguaged",
        "com.apple.duetexpertd"
      ]
    }
  }
}
```

> `llmKeepApps` (v2.2.0, optionnel) : liste des apps gardées par le Mode LLM (bundle ids, ex. `"app.omlx"`). Absente = liste par défaut ; elle est écrite par les cases de l'onglet Debloat.  
> Les profils Focus créés depuis l'interface sont sauvegardés automatiquement dans ce fichier.  
> Le scheduler est **suspendu** pendant l'activation d'un profil Focus et relancé à la désactivation. Les redémarrages différés en attente sont annulés à l'activation (v2.0.1).

---

## Sécurité

- Le panneau tourne avec `contextIsolation: true` et `nodeIntegration: false` — le code du renderer n'a pas accès direct à Node.js.
- Les labels launchctl saisis dans l'éditeur de profils sont validés contre le pattern `[a-zA-Z0-9._-]+` avant toute commande.
- Les processus root ne peuvent pas être fermés ou suspendus depuis l'interface.
- La purge Time Machine exige une authentification Touch ID à chaque déclenchement.
- **Debloat** : le renderer n'envoie qu'une clé de niveau, les arguments sont figés côté main ; la confirmation est faite côté main ; `--disable-sip` n'est jamais exposé ; l'empreinte SHA-256 du script est vérifiée avant toute exécution en root (`npm run debloat:pin` après une mise à jour volontaire du script) ; la règle sudoers ne contient que des commandes exactes, validées par `visudo` avant installation.
- **Mode LLM** : la liste des apps est calculée côté main ; le bundle id est revérifié sur le pid avant chaque fermeture.
- Les tokens, mots de passe et secrets ne transitent pas par l'application.

---

## Dépannage

| Problème | Solution |
|---|---|
| L'icône n'apparaît pas | Vérifier que l'app n'est pas bloquée par Gatekeeper (`xattr -d com.apple.quarantine MacMonitor.app`) |
| Le panneau ne s'ouvre pas | Cliquer sur l'icône (gauche ou droit — identiques) ; si ça ne répond pas, forcer l'arrêt via Moniteur d'activité (`pkill -x MacMonitor`) et relancer |
| Une app se relance pendant un Focus | Corrigé en v2.0.1 — vérifier que l'app installée est bien à jour (`MacMonitor.app` version 2.0.1) |
| Un daemon ne se restaure pas | Son plist est introuvable dans `/System/Library/LaunchAgents` — le lancer manuellement ou redémarrer la session |
| La purge TM échoue | Vérifier que la règle sudoers `cpumonitor-tmpurge` est en place (voir CHANGELOG v1.1.0) |
| Pas de bip lors d'une alerte mémoire critique | Le bip utilise le son système natif (`shell.beep()`), indépendant des réglages de notifications — vérifier que le volume système n'est pas coupé |
| Une action Debloat ou Mode LLM n'a pas l'effet attendu | Lire `~/Library/Logs/mac-monitor/macmonitor.log` : chaque étape y est tracée |
| Touch ID n'est pas proposé, le mot de passe est demandé | Carte Touch ID « à mettre à jour » ou « non configuré » → **Réactiver** / **Activer** |
| Total n'a rien changé aux services | Normal si tout est déjà désactivé (« nothing to change ») ; les apps sont tout de même fermées |
| Un disque externe ne se monte plus | `fskitd` coupé (Équilibré ou Total) → **Restaurer** |
| Insync ne synchronise plus | Démon arrêté par le Mode LLM → **Rouvrir**, ou quitter MacMonitor |
| `schedule.json` corrompu | Supprimer `~/Library/Application Support/mac-monitor/schedule.json` — un fichier par défaut est recréé au prochain démarrage |
