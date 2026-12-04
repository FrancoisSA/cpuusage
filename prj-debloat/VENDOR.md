# prj-debloat — copie embarquée

- Source : https://github.com/OleksandrKrupko/mac-os-debloat (licence MIT)
- Version : 0.14.1, commit amont `30a3bc052dc72c1a394ea429d1fe5660f7152892`
- Copie sans historique git (décision du 2026-12-04) : plus de mise à jour par `git pull`.

## Modification locale (seule différence avec l'amont)

`debloat`, en tête de fichier : l'UID de l'utilisateur peut être imposé par `DEBLOAT_UID`
(ou `SUDO_UID` sous sudo), et le dossier de sauvegarde `~/.mac-os-debloat` suit cet UID
(`pwd`) au lieu de `$HOME`. Pourquoi : MacMonitor lance debloat en root (dialogue admin ou
sudo + Touch ID) ; sans cela `os.getuid()` vaut 0, le domaine `gui/<uid>` de l'utilisateur
est manqué et la sauvegarde partirait dans /var/root.

## Mise à jour de debloat

Après tout changement de `debloat`, recalculer l'empreinte épinglée :
`npm run debloat:pin` (met à jour `EXPECTED_SHA256` dans `debloat.js`).
Sans cela MacMonitor refuse d'exécuter le script en root.
