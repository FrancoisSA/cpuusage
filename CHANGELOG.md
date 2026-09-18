# Changelog

Toutes les modifications notables de MacMonitor (ex-CPU Monitor) sont consignées ici.
Format basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.0.0/),
versionnage [SemVer](https://semver.org/lang/fr/).

## [2.1.0] - 2026-09-18

### Ajouté

- **Caféinate** : bouton ☕ dans l'en-tête du panneau qui empêche la mise en veille de l'écran et du système (`powerSaveBlocker.start('prevent-display-sleep')`, équivalent de `caffeinate -di`). État visible immédiatement : bouton allumé en jaune dans le panneau, pastille jaune sur l'icône menubar, tooltip `☕ éveillé`. Arrêt explicite du blocker dans `before-quit`.
- **Pression mémoire réelle** : lecture de `kern.memorystatus_vm_pressure_level` (normal / attention / critique), throttlée à ~2s. Plus fiable que le % de RAM utilisée, qui est trompeur sur macOS à cause de la compression mémoire agressive.
  - La jauge RAM de l'en-tête et la barre droite de l'icône menubar affichent désormais ce niveau (remplissage par tiers, couleur verte/orange/rouge) au lieu du % brut.
  - Carte dédiée « Pression mémoire » dans l'onglet Aperçu.
  - **Alerte** quand le niveau passe critique : notification macOS + bip système (`shell.beep()`, audible même en Ne pas déranger) + anneau pulsant rouge sur la jauge. Cooldown de 3 min entre deux alertes. Activable/désactivable via `memoryPressureAlert.enabled` dans `schedule.json` (activé par défaut).

### Modifié

- **Menu contextuel clic droit supprimé.** Clic gauche et clic droit sur l'icône ouvrent désormais le même panneau — toutes les actions (Top CPU/RAM, horaires, profils Focus, purge Time Machine, Moniteur d'activité, Quitter) vivent dans le panneau et son pied de page.
- Nouveau pied de panneau toujours visible avec les actions système (**Moniteur d'activité**, **Quitter**).
- Bouton **Purger les snapshots (Touch ID)** déplacé dans l'onglet Planning.

## [2.0.1] - 2026-08-21

### Corrigé

- **Mode Focus : plus de redémarrage automatique intempestif d'une app.** Les redémarrages différés programmés par les seuils CPU/RAM et les règles cycliques (via `setTimeout`) n'étaient pas annulés à l'entrée en mode Focus. Un redémarrage armé juste avant l'activation se déclenchait donc pendant la session Focus et relançait l'app concernée (ex. Insync). Ces timers sont désormais suivis (`pendingRestarts`), annulés au démarrage d'un profil Focus, et tout redémarrage automatique est refusé tant qu'un Focus est actif. Les machines à états des seuils CPU/RAM sont réarmées à la sortie pour reprendre la surveillance normalement.

## [2.0.0] - 2026-08-07

### Ajouté — MacMonitor v2

- **Panneau popover** : clic gauche sur l'icône ouvre un panneau à 4 onglets (Aperçu, Processus, Focus, Planning).
- **Gestionnaire de processus interactif** : liste complète triable/filtrable avec badge de catégorie (App / Agent), actions ⏸ suspendre (SIGSTOP), ▶ reprendre (SIGCONT), ⊗ fermer (SIGTERM ou `launchctl bootout`).
- **Profils Focus multi-profils** : créer, éditer et supprimer des profils nommés directement dans l'interface. Chaque profil définit une liste d'apps à fermer et de daemons LaunchAgent à suspendre.
- **Suspension du scheduler** pendant l'activation d'un profil Focus — les règles de cycle, d'horaire et de seuil CPU/RAM ne s'exécutent pas pendant la session intensive.
- **Éditeur de profils in-app** avec validation des labels launchctl (`[a-zA-Z0-9._-]+`).
- `preload.js` avec `contextIsolation: true` — le renderer n'a aucun accès direct à Node.js.
- Migration automatique du format v1.x (`focusMode` / `focusModeDaemons`) vers `focusProfiles`.

### Corrigé

- `getCpuLoad()` n'est plus appelé deux fois par seconde quand le panneau est ouvert — les valeurs CPU/RAM sont calculées une seule fois dans le timer 1s de la tray et partagées via un cache module-level.
- `refreshGuiAppPids()` passe de `execSync` (bloquant jusqu'à 2s) à `spawn` non-bloquant.

### Sécurité

- Labels launchctl validés côté main avant toute exécution (`launchctl bootout`/`bootstrap`).
- Processus root non contrôlables depuis l'UI (boutons désactivés).

### Renommé

- Projet renommé **MacMonitor** (était CPU Monitor). `appId` → `com.francoissalazar.macmonitor`, `name` → `mac-monitor`, version → 2.0.0.

## [1.2.0] - 2026-08-05

### Ajouté
- **Alerte de sauvegarde Time Machine en retard** : notification native macOS
  si aucune sauvegarde destination réussie n'a eu lieu depuis plus de N jours
  (défaut : 2). Notification limitée à une fois par jour.
- Ligne de statut dans le menu : `✅ / ⚠️ Time Machine : dernière il y a X`.
- Nouveau bloc de configuration `timemachineAlert` (`enabled`, `maxAgeDays`).

### Détails techniques
- La dernière sauvegarde est lue dans `SnapshotDates` du plist système
  `/Library/Preferences/com.apple.TimeMachine.plist` (lecture seule, sans root).
- Les champs `StableLocalSnapshotDate` / `ReferenceLocalSnapshotDate`
  (snapshots APFS **locaux**) et `AttemptDates` (tentatives échouées) sont
  **ignorés** : sinon un disque de sauvegarde débranché passerait inaperçu.
- Lecture throttlée à une fois toutes les 30 minutes, résultat mis en cache.

## [1.1.0] - 2026-08-05

### Ajouté
- **Purge journalière des snapshots locaux Time Machine** via
  `tmutil thinlocalsnapshots`. Déclenchement planifié à heure fixe
  (défaut 13:00) ou à la demande depuis le menu.
- **Authentification Touch ID** obligatoire avant chaque purge
  (`systemPreferences.promptTouchID`).
- Nouveau bloc de configuration `timemachinePurge` dans `schedule.json`
  (`enabled`, `time`, `reclaimBytes`, `urgency`).
- Bouton de menu « Purger les snapshots Time Machine (Touch ID)… » et
  ligne récapitulative de la purge planifiée.

### Sécurité
- La commande root est **figée dans le code** ; `schedule.json` ne contrôle
  que l'activation, l'heure et les paramètres numériques — un fichier de
  config altéré ne peut pas détourner la règle sudoers.
- Élévation de privilège limitée au seul sous-verbe
  `tmutil thinlocalsnapshots` via `/etc/sudoers.d/cpumonitor-tmpurge`
  (NOPASSWD), non destructif pour les données réelles.
- Verrou d'état (`idle`/`prompting`/`running`) empêchant les prompts Touch ID
  et exécutions concurrents.

## [1.0.0]

### Ajouté
- Moniteur CPU/RAM dans la barre de menu macOS (icône à deux barres colorées).
- Top 3 des processus CPU et RAM au clic droit.
- Scheduler : ouverture/fermeture d'apps à horaire fixe, règles cycliques,
  seuils CPU et RAM avec redémarrage automatique.
- Lancement au démarrage de session.
