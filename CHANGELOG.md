# Changelog

Toutes les modifications notables de MacMonitor (ex-CPU Monitor) sont consignées ici.
Format basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.0.0/),
versionnage [SemVer](https://semver.org/lang/fr/).

## [2.2.0] - 2026-12-04

### Ajouté

- **Onglet Debloat** : intègre [mac-os-debloat](https://github.com/OleksandrKrupko/mac-os-debloat) (copie dans `prj-debloat/`, voir `prj-debloat/VENDOR.md`). Affiche l'état des services launchd Apple (`--status`), propose pour chaque niveau un **Aperçu** (`--dry-run`, sans droits) et **Appliquer** : Télémétrie, Équilibré, Total (`--disable-all`), Restaurer, Tout réactiver. `--disable-sip` n'est volontairement pas exposé.
- Sécurité : sans Touch ID configuré, l'application passe par le dialogue admin macOS ; le script exécuté en root est toujours une copie vérifiée (jamais le fichier modifiable de l'app sous une règle NOPASSWD) ; confirmation native côté main (case à cocher obligatoire pour « Total ») ; empreinte SHA-256 du script vérifiée avant chaque exécution en root (`npm run debloat:pin` après toute mise à jour) ; le renderer n'envoie qu'une clé de niveau.
- `debloat.js` (module) et `tests/debloat.test.js` (`npm test`).
- **Touch ID pour Debloat** (bouton « Activer » de l'onglet, mot de passe demandé une seule fois) : copie du script appartenant à root dans `/Library/PrivilegedHelperTools/` et règle `/etc/sudoers.d/macmonitor-debloat` limitée à 5 commandes exactes (Télémétrie, Équilibré, Total, Restaurer, Tout réactiver), contrôlée par `visudo -cf` avant mise en place. Ensuite MacMonitor demande Touch ID puis lance `sudo -n`. **Total** est inclus (sur demande), avec sa case de confirmation obligatoire ; un fichier repère `macmonitor-debloat.rules` signale des règles périmées. « Désactiver » retire tout. Compromis : un processus de la session pourrait lancer ces 5 commandes réversibles sans Touch ID.
- Mode LLM : l'erreur de fermeture est affichée (autorisation Automatisation refusée, app en attente d'une réponse) ; `NSAppleEventsUsageDescription` ajouté au build pour que macOS puisse demander l'autorisation.
- **Mode LLM** (onglet Debloat) : ferme proprement les apps du Dock inutiles aux LLM (`llmapps.js`). Fermeture douce par AppleScript (une app avec un document non enregistré reste ouverte, jamais de kill), liste affichée et confirmée avant fermeture, bouton **Rouvrir**. Navigateurs (Safari, Chrome, Firefox, Arc, Brave, Edge…) et messageries (Messages, WhatsApp, Telegram, Signal, Slack, Discord, Teams, Zoom, Mail…) fermés même réduits à la barre de menus, avec leur catégorie affichée. Protégés par défaut : Finder, MacMonitor, VS Code/Cursor, terminaux, Claude, oMLX, LM Studio, Ollama, Moniteur d'activité, Réglages Système ; extensible par `llmKeepApps` (bundle ids ou noms) dans `schedule.json`.

- **Total ferme aussi les apps inutiles** : la confirmation liste les apps concernées ; après le debloat (même s'il n'y a plus rien à désactiver), elles sont fermées proprement.
- **Mode LLM** : fermeture par `NSRunningApplication.terminate` (JXA) au lieu d'AppleScript, donc sans autorisation « Automatisation » (qui faisait échouer la fermeture) ; ajout des apps tierces de la barre de menus installées dans /Applications ou ~/Applications (Insync…). Tailscale protégé par défaut.
- **Pas de relance automatique** pendant le mode LLM : le planificateur (ouverture planifiée, redémarrage après seuil CPU/RAM ou cycle) ne rouvre plus les apps fermées (Insync). Levé par **Rouvrir** ou à la fermeture de MacMonitor.

- **Journal** `~/Library/Logs/mac-monitor/macmonitor.log` (`logger.js`, 1 Mo max + une archive) : chaque étape d'un niveau Debloat et chaque fermeture d'app y est tracée ; les `console.error` existants y sont aussi redirigés.
- `levelflow.js` : enchaînement d'un niveau (confirmation, Touch ID ou mot de passe, debloat, fermeture des apps) sorti de `main.js` et couvert par 11 tests ; plus aucune erreur avalée (`.catch(() => [])` supprimés : un échec de la liste des apps s'affiche au lieu de « 0 app »).
- Tests d'intégration manuels : `tests/e2e/llmapps.electron.js` (fermeture réelle de la Calculette dans Electron) et `tests/e2e/app-eval.js` (appel des gestionnaires de l'app lancée avec `--inspect`).

- **Démon d'Insync** (`isdaemon`, root, KeepAlive launchd) arrêté par `launchctl bootout` quand Insync est fermé par le mode LLM ou Total ; relancé par **Rouvrir**, à la fermeture de MacMonitor, ou au redémarrage du Mac. Deux commandes exactes ajoutées à la règle sudoers (réactiver Touch ID une fois).

- **Liste dynamique « Garder »** (carte Mode LLM) : une case « Fermer » par app ouverte, pré-cochée pour les apps inutiles ; décocher = garder l'app. Enregistrée dans `llmKeepApps` (schedule.json), qui remplace alors la liste par défaut. Finder et MacMonitor sont toujours gardés (case verrouillée). Le bouton « Aperçu » du mode LLM est remplacé par cette liste. Réglages Système n'est plus gardé par défaut.

### Corrigé

- **Insync tué puis relancé à chaque démarrage de MacMonitor** : la règle cyclique (`cycleRules`) partait d'un historique vide et se déclenchait immédiatement. Le cycle part désormais du lancement.

### Modifié

- `prj-debloat/debloat` : l'UID de l'utilisateur peut être imposé par `DEBLOAT_UID` (l'exécution en root manquait sinon le domaine `gui/<uid>`).
- Onglets légèrement resserrés pour en loger cinq dans le panneau ; `package.json` : `debloat.js` et le script embarqué (`extraResources`) ajoutés au build.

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
