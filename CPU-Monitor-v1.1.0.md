# CPU Monitor — Manuel utilisateur

- **Version :** 1.1.0
- **Date :** 2026-08-05
- **Plateforme :** macOS (barre de menu)

---

## 1. Présentation

CPU Monitor est une petite application qui vit dans la **barre de menu**
macOS (pas d'icône dans le Dock). Elle affiche en temps réel la charge
**CPU** et **RAM** sous forme de deux barres colorées, et embarque un
planificateur capable de gérer des applications et, depuis la v1.1.0, de
**purger les snapshots locaux Time Machine** pour récupérer de l'espace
disque.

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
`cycleRules`, `schedules`, et `timemachinePurge` (nouveau en v1.1.0).

---

## 4. Purge des snapshots Time Machine (nouveau en 1.1.0)

macOS conserve des **snapshots locaux** de Time Machine sur le disque de
démarrage. Ils peuvent occuper plusieurs dizaines de Go. Cette
fonctionnalité les purge automatiquement pour libérer de l'espace.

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
> snapshots locaux existants. S'il y en a moins, il en récupère moins.
> Rien de destructif : seuls des snapshots locaux temporaires sont supprimés.

### 4.2 Touch ID

Chaque purge (planifiée **ou** manuelle) demande une **authentification
Touch ID**. Conséquence : la purge planifiée nécessite ta **présence
physique** à l'heure prévue. Si tu ne réponds pas au prompt, l'app
**attend** simplement, sans relancer ; une nouvelle tentative aura lieu le
lendemain. Le bouton du menu reste disponible pour purger à la demande.

### 4.3 Installation requise (une seule fois)

`tmutil` exige les droits **root**. Pour éviter toute saisie de mot de
passe, une règle `sudoers` dédiée autorise **uniquement** ce sous-verbe.
À exécuter **une fois** dans **Terminal.app** :

```bash
printf 'VOTRE_UTILISATEUR ALL=(root) NOPASSWD: /usr/bin/tmutil thinlocalsnapshots *\n' \
  | sudo tee /etc/sudoers.d/cpumonitor-tmpurge >/dev/null \
  && sudo chmod 440 /etc/sudoers.d/cpumonitor-tmpurge \
  && sudo visudo -cf /etc/sudoers.d/cpumonitor-tmpurge
```

Remplacer `VOTRE_UTILISATEUR` par le nom retourné par `whoami`.

Vérification (ne demande pas de mot de passe, n'exécute rien) :

```bash
sudo -n -l /usr/bin/tmutil thinlocalsnapshots / 100000000000 4
```

Pour **désinstaller** la règle :

```bash
sudo rm /etc/sudoers.d/cpumonitor-tmpurge
```

### 4.4 Sécurité

- La commande root est **figée dans le code** de l'application ; le fichier
  `schedule.json` ne pilote que l'activation, l'heure et les paramètres
  numériques. Un `schedule.json` altéré ne peut donc pas détourner la
  règle sudoers vers une autre commande.
- La règle NOPASSWD est **restreinte au seul sous-verbe**
  `tmutil thinlocalsnapshots`, qui n'affecte que des snapshots locaux.

---

## 5. Dépannage

| Symptôme                                   | Cause probable / solution                                    |
|--------------------------------------------|--------------------------------------------------------------|
| Le prompt Touch ID s'affiche puis rien     | Règle `sudoers` absente → refaire l'étape §4.3.              |
| Aucun prompt Touch ID                      | Machine sans Touch ID, ou capteur indisponible.             |
| La purge planifiée ne se déclenche pas     | `enabled` à `false`, mauvaise heure, ou absence au prompt.  |
| Erreurs `[tmpurge]`                        | Consulter la sortie de l'app (lancée via `npm start`).      |

---

*CPU Monitor 1.1.0 — 2026-08-05*
