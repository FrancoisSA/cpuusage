# Changelog

Toutes les modifications notables de CPU Monitor sont consignées ici.
Format basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.0.0/),
versionnage [SemVer](https://semver.org/lang/fr/).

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
