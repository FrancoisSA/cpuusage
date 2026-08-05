# CPU Monitor — Manuel utilisateur

- **Version :** 1.2.0
- **Date :** 2026-08-05
- **Plateforme :** macOS (barre de menu)

---

## 1. Présentation

CPU Monitor est une petite application qui vit dans la **barre de menu**
macOS (pas d'icône dans le Dock). Elle affiche en temps réel la charge
**CPU** et **RAM** sous forme de deux barres colorées, et embarque un
planificateur capable de gérer des applications, de **purger les snapshots
locaux Time Machine**, et d'**alerter en cas de sauvegarde Time Machine en
retard**.

L'icône se compose de deux barres verticales :
- **Barre de gauche** : charge CPU.
- **Barre de droite** : charge RAM.
- Couleur : verte (< 40 %), orange (40–70 %), rouge (> 70 %).

---

## 2. Menu (clic droit sur l'icône)

- **CPU / RAM** : pourcentages instantanés.
- **Top CPU** : les 3 processus les plus gourmands en CPU.
- **Top RAM** : les 3 processus les plus gourmands en mémoire.
- **Horaires programmés** : résumé des règles actives.
- **Time Machine : dernière il y a X** : statut de la dernière sauvegarde
  (✅ à jour / ⚠️ en retard) — voir §5.
- **Purger les snapshots Time Machine (Touch ID)…** : lance une purge
  immédiate (voir §4).
- **Modifier les horaires…** : ouvre le fichier de configuration.
- **Ouvrir le Moniteur d'activité**.
- **Quit** : quitte l'application.

L'application se **lance automatiquement à l'ouverture de session**.

---

## 3. Configuration (`schedule.json`)

Le fichier de configuration se trouve dans :

```
~/Library/Application Support/cpu-monitor/schedule.json
```

Le plus simple est de l'ouvrir via le menu **« Modifier les horaires… »**.
Les modifications sont relues automatiquement (pas besoin de redémarrer
l'app pour un changement de `schedule.json`).

Sections disponibles : `intervalSeconds`, `cpuThreshold`, `ramThreshold`,
`cycleRules`, `schedules`, `timemachinePurge`, `timemachineAlert`.

---

## 4. Purge des snapshots Time Machine

macOS conserve des **snapshots locaux** de Time Machine sur le disque de
démarrage. Ils peuvent occuper plusieurs dizaines de Go. Cette
fonctionnalité les purge pour libérer de l'espace.

### 4.1 Configuration

```json
"timemachinePurge": {
  "enabled": true,
  "time": "13:00",
  "reclaimBytes": 100000000000,
  "urgency": 4
}
```

| Champ          | Rôle                                                                 |
|----------------|----------------------------------------------------------------------|
| `enabled`      | `true` pour activer la purge planifiée.                              |
| `time`         | Heure quotidienne au format `HH:MM`.                                 |
| `reclaimBytes` | Espace à tenter de libérer, en octets (`100000000000` = 100 Go).     |
| `urgency`      | Agressivité de 1 à 4 (4 = le plus agressif).                         |

> **Note :** `tmutil` libère *jusqu'à* la quantité demandée, parmi les
> snapshots locaux existants. Rien de destructif : seuls des snapshots
> locaux temporaires sont supprimés.

### 4.2 Touch ID

Chaque purge (planifiée **ou** manuelle) demande une **authentification
Touch ID**. La purge planifiée nécessite donc ta **présence physique** à
l'heure prévue. Si tu ne réponds pas au prompt, l'app **attend** simplement,
sans relancer ; une nouvelle tentative aura lieu le lendemain.

### 4.3 Installation requise (une seule fois)

`tmutil` exige les droits **root**. Une règle `sudoers` dédiée autorise
**uniquement** ce sous-verbe. À exécuter **une fois** dans **Terminal.app** :

```bash
printf 'VOTRE_UTILISATEUR ALL=(root) NOPASSWD: /usr/bin/tmutil thinlocalsnapshots *\n' \
  | sudo tee /etc/sudoers.d/cpumonitor-tmpurge >/dev/null \
  && sudo chmod 440 /etc/sudoers.d/cpumonitor-tmpurge \
  && sudo visudo -cf /etc/sudoers.d/cpumonitor-tmpurge
```

Remplacer `VOTRE_UTILISATEUR` par le nom retourné par `whoami`.
Pour **désinstaller** : `sudo rm /etc/sudoers.d/cpumonitor-tmpurge`.

---

## 5. Alerte de sauvegarde Time Machine en retard (nouveau en 1.2.0)

L'application vérifie régulièrement la date de la **dernière sauvegarde
Time Machine réussie** et affiche une **notification macOS** si elle
dépasse un seuil (par défaut : 2 jours). Pratique pour repérer un disque de
sauvegarde débranché ou des sauvegardes qui échouent silencieusement.

### 5.1 Configuration

```json
"timemachineAlert": {
  "enabled": true,
  "maxAgeDays": 2
}
```

| Champ        | Rôle                                                         |
|--------------|--------------------------------------------------------------|
| `enabled`    | `true` pour activer l'alerte.                               |
| `maxAgeDays` | Seuil en jours au-delà duquel une alerte est émise.         |

### 5.2 Comportement

- La notification est émise **au plus une fois par jour** tant que la
  sauvegarde reste en retard (pas de spam).
- Le menu affiche en permanence le statut : `✅ Time Machine : dernière il
  y a 3 h` ou `⚠️ Time Machine : dernière il y a 5 j`.
- Si aucune sauvegarde n'est trouvée du tout, l'alerte le signale
  explicitement.

### 5.3 Fiabilité (détail technique)

La date est lue dans la clé **`SnapshotDates`** du plist système
`/Library/Preferences/com.apple.TimeMachine.plist` (lecture seule, sans
droits root). Cette clé ne recense que les **sauvegardes destination
réussies**.

L'application **ignore volontairement** :
- `StableLocalSnapshotDate` / `ReferenceLocalSnapshotDate` : ce sont des
  snapshots **APFS locaux**, créés en permanence **même quand le disque de
  sauvegarde est débranché**. S'y fier masquerait un retard réel.
- `AttemptDates` : inclut les **tentatives échouées**.

La lecture est limitée à une fois toutes les 30 minutes (résultat en cache).

---

## 6. Dépannage

| Symptôme                                   | Cause probable / solution                                    |
|--------------------------------------------|--------------------------------------------------------------|
| Le prompt Touch ID s'affiche puis rien     | Règle `sudoers` absente → refaire l'étape §4.3.              |
| Aucun prompt Touch ID                      | Machine sans Touch ID, ou capteur indisponible.             |
| La purge planifiée ne se déclenche pas     | `enabled` à `false`, mauvaise heure, ou absence au prompt.  |
| Pas de notification d'alerte TM            | Notifications non autorisées pour l'app, ou `enabled: false`. |
| Alerte TM inattendue                       | Sauvegarde réellement en retard : la clé `SnapshotDates` fait foi. |
| Erreurs `[tmpurge]` / `[tmalert]`          | Consulter la sortie de l'app (lancée via `npm start`).      |

---

*CPU Monitor 1.2.0 — 2026-08-05*
