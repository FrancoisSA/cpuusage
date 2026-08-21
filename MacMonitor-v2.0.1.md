# MacMonitor — Guide utilisateur v2.0.1

**Date :** 2026-08-21  
**Version :** 2.0.1

---

## Présentation

MacMonitor est une application macOS qui vit dans la barre de menu. Elle affiche en temps réel la charge CPU et la RAM, permet de gérer les processus (fermer, suspendre, reprendre), et propose des profils Focus pour libérer des ressources avant une opération intensive (génération LLM locale, rendu vidéo, compilation…).

> **Nouveau en 2.0.1 :** correction du mode Focus — une application ne peut plus être relancée automatiquement (par un seuil CPU/RAM ou une règle cyclique) pendant qu'un profil Focus est actif. Voir [Activer / Désactiver un profil](#activer--désactiver-un-profil).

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
- **Barre gauche** : charge CPU globale
- **Barre droite** : RAM utilisée

Couleur : vert (< 40 %) → orange (40–70 %) → rouge (> 70 %).

Le tooltip affiche les pourcentages exacts : `MacMonitor  CPU: 42%  RAM: 61%`.

| Action | Résultat |
|---|---|
| **Clic gauche** | Ouvre / ferme le panneau principal |
| **Clic droit** | Menu contextuel compact |

---

## Panneau principal

Le panneau s'ouvre sous l'icône. Il se ferme automatiquement en cliquant en dehors.

### Barre d'en-tête

Deux jauges horizontales CPU et RAM avec pourcentage en temps réel (mise à jour chaque seconde).

Si un profil Focus est actif, une pastille bleue `⚡ NomDuProfil ✕` apparaît à droite — cliquer sur ✕ désactive le profil et restaure les applications.

---

### Onglet Aperçu

Quatre tuiles : CPU %, RAM %, RAM utilisée, RAM libre.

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

Lien **Modifier schedule.json →** pour ouvrir le fichier de configuration dans l'éditeur par défaut.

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

> Les profils Focus créés depuis l'interface sont sauvegardés automatiquement dans ce fichier.  
> Le scheduler est **suspendu** pendant l'activation d'un profil Focus et relancé à la désactivation. Les redémarrages différés en attente sont annulés à l'activation (v2.0.1).

---

## Clic droit — menu contextuel

Accès rapide sans ouvrir le panneau :

- **Top CPU / Top RAM** — 3 processus les plus gourmands
- **Profils Focus** — liste pour activer directement un profil, ou désactiver le profil actif
- **Horaires programmés** — résumé des prochaines règles
- **Modifier les horaires…** — ouvre schedule.json
- **Purger les snapshots Time Machine** — déclenche une purge manuelle (Touch ID requis)
- **Ouvrir le Moniteur d'activité**
- **Quit**

---

## Sécurité

- Le panneau tourne avec `contextIsolation: true` et `nodeIntegration: false` — le code du renderer n'a pas accès direct à Node.js.
- Les labels launchctl saisis dans l'éditeur de profils sont validés contre le pattern `[a-zA-Z0-9._-]+` avant toute commande.
- Les processus root ne peuvent pas être fermés ou suspendus depuis l'interface.
- La purge Time Machine exige une authentification Touch ID à chaque déclenchement.
- Les tokens, mots de passe et secrets ne transitent pas par l'application.

---

## Dépannage

| Problème | Solution |
|---|---|
| L'icône n'apparaît pas | Vérifier que l'app n'est pas bloquée par Gatekeeper (`xattr -d com.apple.quarantine MacMonitor.app`) |
| Le panneau ne s'ouvre pas | Cliquer gauche sur l'icône ; si ça ne répond pas, relancer depuis le menu clic droit → Quit |
| Une app se relance pendant un Focus | Corrigé en v2.0.1 — vérifier que l'app installée est bien à jour (`MacMonitor.app` version 2.0.1) |
| Un daemon ne se restaure pas | Son plist est introuvable dans `/System/Library/LaunchAgents` — le lancer manuellement ou redémarrer la session |
| La purge TM échoue | Vérifier que la règle sudoers `cpumonitor-tmpurge` est en place (voir CHANGELOG v1.1.0) |
| `schedule.json` corrompu | Supprimer `~/Library/Application Support/mac-monitor/schedule.json` — un fichier par défaut est recréé au prochain démarrage |
