# MacMonitor — Product Requirements Document

**Version :** 2.0  
**Date :** 2026-08-07  
**Statut :** Brouillon  
**Auteur :** Francois Salazar

---

## 1. Vision

CPUMonitor v1.x est un moniteur menubar minimaliste. MacMonitor v2.x devient un **gestionnaire de ressources macOS** : il surveille le système, aide à identifier les processus gourmands, et permet de libérer de la RAM/CPU en un clic — avec une interface soignée et des profils configurables.

**Cas d'usage cible :** préparer le Mac pour des opérations intensives (génération de code par un LLM local, rendu vidéo, compilation, etc.) sans avoir à ouvrir le Moniteur d'activité.

---

## 2. État actuel — CPUMonitor v1.2

| Fonctionnalité | État |
|---|---|
| Icône menubar CPU + RAM (barres colorées) | ✅ |
| Top 3 processus CPU et RAM | ✅ |
| Scheduler : open/close apps à heure fixe | ✅ |
| Règles cycliques (relance toutes les N min) | ✅ |
| Seuils CPU et RAM → relance app | ✅ |
| Purge snapshots Time Machine (Touch ID) | ✅ |
| Alerte si sauvegarde TM en retard | ✅ |
| Mode focus : fermer apps + daemons LaunchAgent | ✅ (v1.3-dev) |

**Limite principale :** tout passe par un menu contextuel — pas de liste de processus interactive, pas d'actions directes sur un processus arbitraire, UI non personnalisable.

---

## 3. Objectifs v2.0

1. **Gestionnaire de processus interactif** — voir, filtrer et fermer n'importe quel processus sans ouvrir le Moniteur d'activité.
2. **UI popover** — un panneau natif s'ouvre au clic sur l'icône (comme iStat Menus), avec onglets et listes triables.
3. **Profils Focus** — plusieurs préréglages nommés (ex. « LLM local », « Présentation ») avec leurs propres listes d'apps/daemons à fermer.
4. **Conserver** toute la logique du scheduler existant, accessible depuis le panneau.

---

## 4. Fonctionnalités requises

### 4.1 Panneau principal (nouveau)

Le clic gauche sur l'icône menubar ouvre un **popover Electron** (BrowserWindow sans chrome, positionné sous l'icône, fermé au clic en dehors).

**Onglet Aperçu**
- Jauges circulaires (ou barres larges) CPU global et RAM globale, mises à jour toutes les secondes.
- Température CPU si accessible via `powermetrics` (optionnel, nécessite sudo — v2.1).
- Bouton « Activer le mode focus [profil actif] » en haut à droite.

**Onglet Processus**
- Liste de tous les processus triables par : CPU %, RAM (MB), nom.
- Filtrage par catégorie :
  - **Apps** — processus avec fenêtre visible (background only = false)
  - **Agents** — LaunchAgents utilisateur (com.apple.*)
  - **Autre** — démons système et processus racine (affichage informatif uniquement)
- Pour chaque processus : nom, RAM MB, CPU %, bouton ⊗ pour fermer.
- Bouton « ⊗ Fermer » : envoie SIGTERM ; si le processus est un LaunchAgent connu, utilise `launchctl bootout`.
- Indicateur visuel si un processus est dans un profil Focus actif.

**Onglet Focus**
- Liste des profils Focus définis dans `schedule.json`.
- Pour chaque profil : nom, nombre d'apps, nombre de daemons, bouton Activer / Désactiver.
- Bouton « + Nouveau profil » → ouvre `schedule.json` dans l'éditeur par défaut (v2.0) ou formulaire in-app (v2.1).

**Onglet Planificateur**
- Vue condensée des règles actives du scheduler (horaires, cycles, seuils).
- Lien « Modifier schedule.json » (comportement actuel conservé).
- Statut Time Machine (dernière sauvegarde, prochaine purge).

### 4.2 Icône menubar (évolution)

- Conserver les deux barres CPU + RAM.
- Ajouter un badge optionnel si un profil Focus est actif (point coloré).
- Le **clic droit** conserve un menu contextuel minimal :
  - Profil Focus : activer / désactiver
  - Ouvrir le panneau
  - Quitter

### 4.3 Gestionnaire de processus (nouveau)

- `getProcessList()` : retourne tous les processus avec `{ pid, name, cpuPct, ramMB, category, launchctlLabel?, suspended? }`.
- `closeProcess(pid, name, launchctlLabel?)` : SIGTERM si app GUI, `launchctl bootout` si LaunchAgent connu.
- `suspendProcess(pid)` : envoie SIGSTOP — le processus est gelé, reste en mémoire mais ne consomme plus de CPU.
- `resumeProcess(pid)` : envoie SIGCONT — reprend le processus suspendu.
- La liste indique visuellement l'état suspendu (icône ⏸, ligne grisée).
- Un processus suspendu peut être repris ou tué directement depuis la liste.
- Rafraîchissement toutes les 3 s dans le panneau (pas 1 s : `ps -A` est coûteux).
- La liste des LaunchAgents connus est construite dynamiquement en scannant `/System/Library/LaunchAgents` au démarrage.

### 4.4 Profils Focus (évolution)

Extension du Mode Focus actuel pour supporter plusieurs profils nommés.

```jsonc
// schedule.json — nouveau format
"focusProfiles": {
  "LLM local": {
    "apps": ["Safari", "Slack", "Discord", "Spotify"],
    "daemons": ["com.apple.suggestd", "com.apple.photoanalysisd",
                "com.apple.mediaanalysisd", "com.apple.corespotlightd",
                "com.apple.intelligencecontextd", "com.apple.naturallanguaged",
                "com.apple.duetexpertd"]
  },
  "Présentation": {
    "apps": ["Slack", "Discord", "Mail"],
    "daemons": ["com.apple.suggestd"]
  }
}
```

> **Rétrocompatibilité :** si `focusMode` / `focusModeDaemons` (v1.x) sont présents et que `focusProfiles` est absent, ils sont traités comme un profil nommé `"Défaut"`.

### 4.5 Scheduler et Time Machine (conservés)

Toute la logique existante (scheduler, cycleRules, seuils, purge TM, alerte TM) est conservée sans modification de comportement. Elle est exposée dans l'onglet Planificateur du panneau.

---

## 5. UI/UX

### 5.1 Technologie

| Composant | Choix |
|---|---|
| Fenêtre | `BrowserWindow` Electron sans chrome (`frame: false`), `type: 'panel'` sur macOS |
| Rendu | HTML + CSS vanilla (pas de framework) — légèreté prioritaire |
| Communication | `ipcMain` / `ipcRenderer` (pas d'exposition de Node dans le renderer) |
| Thème | Suit le thème système macOS (dark / light via `prefers-color-scheme`) |

### 5.2 Dimensions et comportement

- Taille : 380 × 560 px (fixe ou avec hauteur min/max).
- Positionnée sous l'icône menubar (calculée via `Tray.getBounds()`).
- Se ferme sur clic en dehors (`blur` event ou click overlay transparent).
- Pas de barre de titre, pas de boutons de fenêtre.
- `alwaysOnTop: true` pour rester devant les autres fenêtres.

### 5.3 Design system

- Couleurs : suivre les couleurs système macOS (CSS `system-ui`, `AccentColor`, etc.).
- Typographie : `-apple-system, BlinkMacSystemFont` (SF Pro).
- Jauges CPU/RAM : barres de progression natives ou canvas 2D simple.
- Bouton ⊗ fermeture de processus : rouge au survol, grisé si processus système.
- Animations : transitions CSS légères (200 ms) sur les mises à jour de liste.

### 5.4 Accessibilité

- Contraste suffisant en mode clair et sombre.
- Labels ARIA sur les éléments interactifs.
- Navigation clavier dans la liste de processus (flèches, Entrée pour fermer).

---

## 6. Spécifications techniques

### 6.1 Architecture des fichiers

```
main.js              — processus principal Electron (logique existante + IPC)
renderer/
  index.html         — structure du panneau
  styles.css         — styles
  renderer.js        — logique UI + appels IPC
preload.js           — bridge contextIsolation (expose API sûre au renderer)
```

### 6.2 API IPC (main → renderer)

| Canal | Direction | Payload |
|---|---|---|
| `system:stats` | main → renderer | `{ cpuPct, ramPct, ramUsedMB, ramTotalMB }` |
| `process:list` | main → renderer | `ProcessInfo[]` |
| `process:close` | renderer → main | `{ pid, name, label? }` |
| `focus:activate` | renderer → main | `{ profileName }` |
| `focus:deactivate` | renderer → main | — |
| `focus:status` | main → renderer | `{ active, profileName, closedApps, bootedDaemons }` |
| `scheduler:rules` | main → renderer | résumé des règles actives |
| `timemachine:status` | main → renderer | `{ lastBackup, nextPurge, stale }` |

### 6.3 Sécurité

- `contextIsolation: true`, `nodeIntegration: false` dans le renderer.
- `preload.js` expose uniquement les fonctions IPC nécessaires via `contextBridge`.
- La liste des processus filtre les PID système (uid 0) pour l'action « fermer » : bouton désactivé, pas de SIGTERM possible depuis l'UI.
- Les labels launchctl acceptés pour `bootout` sont validés contre un pattern `^com\.[a-zA-Z0-9._-]+$`.

---

## 7. Migration et rétrocompatibilité

- Le fichier `schedule.json` existant est lu sans modification.
- Si `focusProfiles` est absent mais `focusMode`/`focusModeDaemons` sont présents, ils sont wrappés automatiquement dans un profil `"Défaut"`.
- L'icône menubar reste identique.
- Le menu contextuel (clic droit) est conservé avec le comportement actuel.

---

## 8. Hors périmètre (v2.0)

- Température CPU/GPU (nécessite `powermetrics` en root — prévu v2.1).
- Graphiques historiques CPU/RAM dans le temps.
- Gestion des processus d'autres utilisateurs (root).
- Notifications push sur seuils depuis le panneau (le scheduler existant gère déjà ça).
- Support multi-écrans (le panneau se positionne toujours sur l'écran principal).
- Raccourci clavier global pour activer/désactiver le mode Focus.

---

## 9. Feuille de route

### Phase 1 — Fondations UI (v2.0-alpha)
- [ ] Créer `preload.js` avec contextBridge
- [ ] Créer `renderer/index.html` + `styles.css` (structure onglets, jauges)
- [ ] Ouvrir le popover au clic gauche sur l'icône
- [ ] IPC `system:stats` → jauges CPU/RAM en temps réel

### Phase 2 — Gestionnaire de processus (v2.0-beta)
- [ ] `getProcessList()` avec catégorisation Apps / Agents / Autre
- [ ] IPC `process:list` → liste dans l'onglet Processus
- [ ] Bouton ⊗ → IPC `process:close` → SIGTERM ou bootout
- [ ] Bouton ⏸ → IPC `process:suspend` → SIGSTOP
- [ ] Bouton ▶ → IPC `process:resume` → SIGCONT (remplace ⏸ si suspendu)

### Phase 3 — Profils Focus (v2.0-beta)
- [ ] Migration `focusMode` → `focusProfiles`
- [ ] Onglet Focus : liste des profils, activer/désactiver
- [ ] Éditeur in-app : créer / renommer / supprimer un profil, ajouter/retirer apps et daemons
- [ ] Intégration badge icône menubar si profil actif

### Phase 4 — Planificateur & TM (v2.0-rc)
- [ ] Onglet Planificateur : affichage règles + statut Time Machine
- [ ] Tests sur macOS 13, 14, 15

### Phase 5 — Polish (v2.0)
- [ ] Dark / Light mode
- [ ] Animations de liste (ajout / suppression de processus)
- [ ] Navigation clavier
- [ ] Mise à jour CHANGELOG et guide utilisateur

---

## 10. Décisions prises

| # | Question | Décision |
|---|---|---|
| Q1 | Suspendre (SIGSTOP) un processus au lieu de le tuer ? | ✅ **Oui** — ⏸/▶ dans la liste de processus |
| Q2 | Éditeur de profils Focus in-app dès v2.0 ? | ✅ **Oui** — formulaire intégré dans l'onglet Focus |
| Q3 | Raccourci clavier global pour le mode Focus ? | ❌ **Non** — hors périmètre |
