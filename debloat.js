'use strict';
// Intégration de mac-os-debloat (copie dans prj-debloat/, cf. VENDOR.md) dans MacMonitor.
//
// Ce module est volontairement SANS dépendance Electron : il ne fait que construire
// et lancer les commandes, la confirmation utilisateur est faite par main.js.
//
// Deux familles d'appels :
//   - lecture (--status, --dry-run) : lancés en utilisateur, sans droits ;
//   - application (--preset, --restore…) : lancés en root via le dialogue admin
//     macOS (osascript « with administrator privileges »). Pas de règle sudoers
//     NOPASSWD : elle donnerait root sur un script Python modifiable par tout
//     processus de la session. À la place, l'empreinte SHA-256 du script est
//     vérifiée AVANT chaque exécution en root.

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PYTHON = '/usr/bin/python3';
const OSASCRIPT = '/usr/bin/osascript';
const READ_TIMEOUT_MS = 60 * 1000;
const APPLY_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_CHARS = 4000;

// Variante Touch ID : copie du script appartenant à root (non modifiable par l'utilisateur)
// + règle sudoers limitée à des commandes EXACTES. L'installation (une fois) passe par le
// dialogue admin ; ensuite MacMonitor demande Touch ID puis lance `sudo -n`.
const HELPER_PATH = '/Library/PrivilegedHelperTools/macmonitor-debloat';
const SUDOERS_PATH = '/etc/sudoers.d/macmonitor-debloat';
// Fichier repère lisible (0644) : empreinte des règles sudoers installées. /etc/sudoers.d est illisible
// pour l'utilisateur, ce repère permet de savoir si les règles sont à jour.
const RULES_MARKER_PATH = '/Library/PrivilegedHelperTools/macmonitor-debloat.rules';
const USERNAME_RE = /^[A-Za-z_][A-Za-z0-9._-]*$/;

// Démons root rattachés à une app (KeepAlive launchd : un simple kill serait relancé
// aussitôt). Arrêtés par `launchctl bootout` quand l'app est fermée par le mode LLM,
// relancés par `bootstrap` (Rouvrir, fermeture de MacMonitor, ou redémarrage du Mac).
// Les commandes sont EXACTES et figées ici : elles sont ajoutées telles quelles au sudoers.
const LAUNCHCTL = '/bin/launchctl';
const COMPANION_DAEMONS = Object.freeze({
  'com.insynchq.insync': Object.freeze({
    name: 'isdaemon (Insync)',
    label: 'com.insynchq.insync.daemon',
    plist: '/Library/LaunchDaemons/com.insynchq.insync.daemon.plist',
  }),
});
const daemonStopArgs = (d) => ['bootout', `system/${d.label}`];
const daemonStartArgs = (d) => ['bootstrap', 'system', d.plist];

// Empreinte épinglée de prj-debloat/debloat. Mise à jour : `npm run debloat:pin`.
const EXPECTED_SHA256 = '0ed4c5fe9809dcee2bcc2f24ef513369832c13dfe7bb3a6933bbf1bacade6a58';

/**
 * Niveaux proposés dans l'UI. Les arguments sont FIGÉS ici : le renderer n'envoie
 * qu'une clé, jamais d'argument de ligne de commande.
 * `dryRun` : le niveau accepte --dry-run (ce n'est pas le cas de --restore).
 */
const LEVELS = Object.freeze({
  telemetry: {
    args: ['--preset', 'telemetry'], dryRun: true, danger: false, touchId: true,
    title: 'Télémétrie',
    desc: 'Analyses, rapports de crash, pubs Apple, Biome. Rien d’utilisable n’est perdu.',
  },
  balanced: {
    args: ['--preset', 'balanced'], dryRun: true, danger: false, touchId: true,
    title: 'Équilibré',
    desc: 'Télémétrie + Siri, Apple Intelligence, iMessage/FaceTime/Continuité, Famille, Actualités/Bourse/Météo. '
        + 'Coupe aussi fskitd (disques externes tiers), les aperçus du Finder et ReportCrash.',
  },
  all: {
    args: ['--disable-all'], dryRun: true, danger: true, touchId: true, closesApps: true,
    title: 'Total',
    desc: 'Tous les services du catalogue : Safari, Photos, Mail, Maps, iCloud, App Store, mises à jour macOS… '
        + 'La connexion iCloud, les achats App Store et l’installation des mises à jour cessent de fonctionner. '
        + 'Ferme aussi toutes les apps inutiles (navigateurs, messageries, Insync…), comme le Mode LLM.',
  },
  restore: {
    args: ['--restore'], dryRun: false, danger: false, touchId: true,
    title: 'Restaurer',
    desc: 'Revient exactement à l’état d’avant la dernière application.',
  },
  enableAll: {
    args: ['--enable-all'], dryRun: true, danger: false, touchId: true,
    title: 'Tout réactiver',
    desc: 'Réactive tous les services et supprime le démon de redémarrage.',
  },
});

let busy = false; // une seule opération à la fois (évite deux dialogues admin empilés)

/** Quote POSIX : entoure de ' et protège les ' internes. */
function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Échappe pour un littéral AppleScript entre guillemets. */
function asEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * SHA-256 d'un fichier.
 * @param {string} file chemin
 * @returns {Promise<string>} empreinte hexadécimale
 * @throws si le fichier est illisible
 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', (err) => reject(new Error('[debloat] Lecture impossible: ' + err.message)))
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * Refuse d'aller plus loin si le script ne correspond pas à l'empreinte épinglée.
 * @param {string} script chemin du script debloat
 * @param {string} [expected] empreinte attendue (défaut : EXPECTED_SHA256)
 * @returns {Promise<void>}
 * @throws si l'empreinte diffère ou si le fichier est illisible
 */
async function assertScriptIntegrity(script, expected = EXPECTED_SHA256) {
  const actual = await sha256File(script);
  if (actual !== expected) {
    throw new Error('[debloat] Empreinte du script inattendue (modifié ?) — exécution en root refusée');
  }
}

/**
 * Commande shell exécutée en root. Rien de ce qui est interpolé ne vient du renderer :
 * `level` est une clé de LEVELS, uid/gid sont validés comme entiers.
 * Le chown final rend à l'utilisateur la sauvegarde (~/.mac-os-debloat) créée par root.
 * @param {string} level clé de LEVELS
 * @param {{script:string, uid:number, gid:number, home:string}} ctx
 * @returns {string}
 * @throws si level inconnu ou uid/gid invalides
 */
function buildApplyCommand(level, { script, uid, gid, home }) {
  const def = Object.hasOwn(LEVELS, level) ? LEVELS[level] : null;
  if (!def) throw new Error('[debloat] Niveau inconnu: ' + level);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid < 0) {
    throw new Error('[debloat] uid/gid invalides');
  }
  const args = def.args.map(shQuote).join(' ');
  const backup = shQuote(path.join(home, '.mac-os-debloat'));
  return `{ DEBLOAT_UID=${uid} HOME=${shQuote(home)} ${PYTHON} -I ${shQuote(script)} ${args} 2>&1; `
       + `rc=$?; /usr/sbin/chown -R ${uid}:${gid} ${backup} 2>/dev/null; exit $rc; }`;
}

/** Script AppleScript qui lance `command` avec le dialogue admin macOS. */
function buildAppleScript(command) {
  return `do shell script "${asEscape(command)}" with administrator privileges`;
}

/** Coupe la sortie pour ne pas gonfler la mémoire ni l'IPC. */
function clip(text) {
  const t = String(text ?? '').trim();
  return t.length > MAX_OUTPUT_CHARS ? '…' + t.slice(-MAX_OUTPUT_CHARS) : t;
}

function runFile(cmd, args, timeout, env) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, env: env ?? process.env }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr, err });
    });
  });
}

/**
 * État courant des services (lecture seule, sans root).
 * @param {string} script chemin de debloat
 * @returns {Promise<{labelsPresent:number, disabled:number, enabled:number, running:number,
 *   disabledButRunning:number, spotlight:string, reclaimableMb:number, bootDaemon:boolean, sipEnabled:boolean}>}
 * @throws si le script échoue ou renvoie du JSON invalide
 */
async function getStatus(script) {
  const r = await runFile(PYTHON, ['-I', script, '--status', '--json'], READ_TIMEOUT_MS);
  if (r.code !== 0) throw new Error('[debloat] --status a échoué: ' + clip(r.stderr || r.err?.message));
  let j;
  try { j = JSON.parse(r.stdout); } catch (e) {
    throw new Error('[debloat] --status: JSON invalide: ' + e.message);
  }
  return {
    labelsPresent: j.labels_present ?? 0,
    disabled: j.disabled ?? 0,
    enabled: j.enabled ?? 0,
    running: Array.isArray(j.running) ? j.running.length : 0,
    disabledButRunning: Array.isArray(j.disabled_but_running) ? j.disabled_but_running.length : 0,
    spotlight: j.spotlight ?? '?',
    reclaimableMb: j.reclaimable_ram_mb ?? 0,
    bootDaemon: j.persist?.installed === true,
    sipEnabled: j.sip?.enabled === true,
  };
}

/**
 * Aperçu d'un niveau (--dry-run, sans root, rien n'est modifié).
 * @param {string} script chemin de debloat
 * @param {string} level clé de LEVELS
 * @returns {Promise<string>} sortie texte (tronquée)
 * @throws si le niveau est inconnu ou ne supporte pas l'aperçu
 */
async function previewLevel(script, level) {
  const def = Object.hasOwn(LEVELS, level) ? LEVELS[level] : null;
  if (!def || !def.dryRun) throw new Error('[debloat] Aperçu indisponible pour: ' + level);
  const r = await runFile(PYTHON, ['-I', script, ...def.args, '--dry-run'], READ_TIMEOUT_MS);
  if (r.code !== 0) throw new Error('[debloat] --dry-run a échoué: ' + clip(r.stderr || r.err?.message));
  return clip(r.stdout);
}

/** Exécute `fn` en exclusivité : une seule opération root à la fois (évite deux dialogues empilés). */
async function exclusive(fn) {
  if (busy) throw new Error('[debloat] Une opération est déjà en cours');
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

/** Lance une commande shell en root via le dialogue admin macOS (mot de passe). */
async function runAdmin(command) {
  const r = await runFile(OSASCRIPT, ['-e', buildAppleScript(command)], APPLY_TIMEOUT_MS);
  // -128 : l'utilisateur a annulé le dialogue d'authentification.
  const cancelled = r.code !== 0 && /\(-128\)|User canceled/i.test(r.stderr || '');
  if (r.code !== 0 && !cancelled) console.error('[debloat] Échec (code ' + r.code + '): ' + clip(r.stderr));
  return { ok: r.code === 0, cancelled, output: clip(r.code === 0 ? r.stdout : (r.stderr || r.stdout)) };
}

/**
 * Applique un niveau en root (dialogue admin macOS, mot de passe). La confirmation
 * utilisateur est à faire AVANT l'appel (main.js).
 * @param {string} script chemin de debloat
 * @param {string} level clé de LEVELS
 * @param {{uid:number, gid:number, home:string}} user utilisateur propriétaire de la session
 * @returns {Promise<{ok:boolean, cancelled:boolean, output:string}>}
 * @throws si le niveau est inconnu, si l'empreinte est mauvaise ou si une opération est en cours
 */
function applyLevel(script, level, user) {
  return exclusive(async () => {
    await assertScriptIntegrity(script);
    return runAdmin(buildApplyCommand(level, { script, ...user }));
  });
}

/**
 * Lignes sudoers : une commande EXACTE par niveau « touchId ». Aucun joker, aucun env.
 * @param {string} username compte autorisé (validé)
 * @returns {string[]}
 * @throws si le nom d'utilisateur est invalide
 */
function buildSudoersLines(username) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    throw new Error('[debloat] Nom d\'utilisateur invalide');
  }
  const lines = ['# Gere par MacMonitor (onglet Debloat) - supprime par "Desactiver Touch ID"'];
  for (const def of Object.values(LEVELS)) {
    if (def.touchId) lines.push(`${username} ALL=(root) NOPASSWD: ${PYTHON} -I ${HELPER_PATH} ${def.args.join(' ')}`);
  }
  for (const d of Object.values(COMPANION_DAEMONS)) {
    lines.push(`${username} ALL=(root) NOPASSWD: ${LAUNCHCTL} ${daemonStopArgs(d).join(' ')}`);
    lines.push(`${username} ALL=(root) NOPASSWD: ${LAUNCHCTL} ${daemonStartArgs(d).join(' ')}`);
  }
  return lines;
}

/** Empreinte des règles sudoers attendues pour cet utilisateur. */
function rulesHash(username) {
  return crypto.createHash('sha256').update(buildSudoersLines(username).join('\n')).digest('hex');
}

/**
 * Commande root d'installation : copie du script (root:wheel), vérification de l'empreinte
 * de la COPIE (évite toute course entre vérification et copie), règle sudoers contrôlée
 * par visudo avant mise en place.
 * @param {{script:string, username:string}} ctx
 * @returns {string}
 */
function buildInstallCommand({ script, username }) {
  const lines = buildSudoersLines(username).map(shQuote).join(' ');
  const tmp = '"$T"';
  return [
    'set -e',
    `/usr/bin/install -m 755 -o root -g wheel ${shQuote(script)} ${HELPER_PATH}`,
    `[ "$(/usr/bin/shasum -a 256 ${HELPER_PATH} | /usr/bin/cut -d' ' -f1)" = ${EXPECTED_SHA256} ] || { /bin/rm -f ${HELPER_PATH}; exit 3; }`,
    'T=$(/usr/bin/mktemp /private/tmp/macmonitor-sudoers.XXXXXX)',
    `/usr/bin/printf '%s\\n' ${lines} > ${tmp}`,
    `/usr/sbin/chown root:wheel ${tmp}`,
    `/bin/chmod 440 ${tmp}`,
    `if /usr/sbin/visudo -cf ${tmp} >/dev/null; then /bin/mv ${tmp} ${SUDOERS_PATH}; else /bin/rm -f ${tmp} ${HELPER_PATH}; exit 4; fi`,
    `/usr/bin/printf '%s' ${rulesHash(username)} > ${RULES_MARKER_PATH}`,
    `/bin/chmod 644 ${RULES_MARKER_PATH}`,
  ].join('; ');
}

/** Commande root de désinstallation de la variante Touch ID. */
function buildUninstallCommand() {
  return `/bin/rm -f ${SUDOERS_PATH} ${HELPER_PATH} ${RULES_MARKER_PATH}`;
}

/**
 * Installe ou retire la variante Touch ID (mot de passe demandé UNE fois).
 * @param {'enable'|'disable'} action
 * @param {string} script chemin de debloat
 * @param {string} username compte à autoriser
 * @returns {Promise<{ok:boolean, cancelled:boolean, output:string}>}
 */
function setTouchIdMode(action, script, username) {
  return exclusive(async () => {
    if (action === 'disable') return runAdmin(buildUninstallCommand());
    if (action !== 'enable') throw new Error('[debloat] Action inconnue: ' + action);
    await assertScriptIntegrity(script);
    return runAdmin(buildInstallCommand({ script, username }));
  });
}

/**
 * État de la variante Touch ID.
 * @param {string} username compte pour lequel les règles sont attendues
 * @returns {Promise<{installed:boolean, current:boolean}>}
 *   current : copie root = script épinglé ET règles sudoers = règles attendues (repère)
 */
async function getTouchIdState(username) {
  if (!fs.existsSync(HELPER_PATH) || !fs.existsSync(SUDOERS_PATH)) return { installed: false, current: false };
  try {
    const scriptOk = (await sha256File(HELPER_PATH)) === EXPECTED_SHA256;
    const marker = fs.existsSync(RULES_MARKER_PATH) ? fs.readFileSync(RULES_MARKER_PATH, 'utf8').trim() : '';
    return { installed: true, current: scriptOk && marker === rulesHash(username) };
  } catch { return { installed: true, current: false }; }
}

/**
 * Applique un niveau via sudo -n (sans mot de passe) APRÈS un Touch ID réussi, fait par l'appelant.
 * @param {string} level clé de LEVELS avec touchId
 * @param {string} username compte autorisé
 * @returns {Promise<{ok:boolean, cancelled:boolean, output:string, needsSetup:boolean}>}
 * @throws si le niveau n'est pas autorisé pour Touch ID
 */
function applyLevelTouchId(level, username) {
  const def = Object.hasOwn(LEVELS, level) ? LEVELS[level] : null;
  if (!def || !def.touchId) throw new Error('[debloat] Niveau non disponible avec Touch ID: ' + level);
  return exclusive(async () => {
    const state = await getTouchIdState(username);
    if (!state.installed || !state.current) {
      return { ok: false, cancelled: false, needsSetup: true, output: 'Touch ID non configuré (ou script mis à jour) : réactivez-le.' };
    }
    const r = await runFile('/usr/bin/sudo', ['-n', PYTHON, '-I', HELPER_PATH, ...def.args], APPLY_TIMEOUT_MS);
    if (r.code !== 0) console.error('[debloat] sudo -n échec (code ' + r.code + '): ' + clip(r.stderr));
    return { ok: r.code === 0, cancelled: false, needsSetup: r.code !== 0 && /password is required/i.test(r.stderr || ''),
             output: clip(r.code === 0 ? r.stdout : (r.stderr || r.stdout)) };
  });
}

/** Vrai si le démon est chargé dans launchd (lecture sans droits). */
async function isDaemonLoaded(d) {
  return (await runFile(LAUNCHCTL, ['print', `system/${d.label}`], 10000)).code === 0;
}

/**
 * Arrête les démons root des apps fermées (sudo -n, règle sudoers exacte).
 * @param {string[]} bundleIds apps effectivement fermées
 * @returns {Promise<{stopped:string[], failed:{name:string, error:string}[]}>} stopped : bundle ids
 */
async function stopCompanionDaemons(bundleIds) {
  const stopped = [], failed = [];
  for (const id of bundleIds) {
    const d = Object.hasOwn(COMPANION_DAEMONS, id) ? COMPANION_DAEMONS[id] : null;
    if (!d || !(await isDaemonLoaded(d))) continue;
    const r = await runFile('/usr/bin/sudo', ['-n', LAUNCHCTL, ...daemonStopArgs(d)], 15000);
    if (r.code === 0) stopped.push(id);
    else {
      const error = /password is required/i.test(r.stderr || '')
        ? 'règle sudoers absente : réactivez Touch ID dans l’onglet Debloat'
        : clip(r.stderr || r.err?.message);
      console.error(`[debloat] Arrêt de ${d.name} impossible: ${error}`);
      failed.push({ name: d.name, error });
    }
  }
  return { stopped, failed };
}

/**
 * Relance les démons arrêtés par stopCompanionDaemons.
 * @param {string[]} bundleIds
 * @returns {Promise<string[]>} noms des démons qui n'ont pas pu être relancés
 */
async function startCompanionDaemons(bundleIds) {
  const failed = [];
  for (const id of bundleIds) {
    const d = Object.hasOwn(COMPANION_DAEMONS, id) ? COMPANION_DAEMONS[id] : null;
    if (!d || (await isDaemonLoaded(d))) continue;
    const r = await runFile('/usr/bin/sudo', ['-n', LAUNCHCTL, ...daemonStartArgs(d)], 15000);
    if (r.code !== 0) { console.error(`[debloat] Relance de ${d.name} impossible: ${clip(r.stderr)}`); failed.push(d.name); }
  }
  return failed;
}

/** Commandes de relance synchrones (fermeture de MacMonitor, où l'asynchrone n'aboutit pas). */
function companionStartCommands(bundleIds) {
  return bundleIds.filter(id => Object.hasOwn(COMPANION_DAEMONS, id))
    .map(id => ['/usr/bin/sudo', ['-n', LAUNCHCTL, ...daemonStartArgs(COMPANION_DAEMONS[id])]]);
}

/** Version sérialisable des niveaux pour le renderer (sans les arguments). */
function describeLevels() {
  return Object.entries(LEVELS).map(([key, d]) => ({
    key, title: d.title, desc: d.desc, danger: d.danger, dryRun: d.dryRun, touchId: d.touchId, closesApps: d.closesApps === true,
  }));
}

module.exports = {
  LEVELS, EXPECTED_SHA256,
  shQuote, asEscape, sha256File, assertScriptIntegrity,
  buildApplyCommand, buildAppleScript,
  buildSudoersLines, buildInstallCommand, buildUninstallCommand, HELPER_PATH, SUDOERS_PATH,
  COMPANION_DAEMONS, stopCompanionDaemons, startCompanionDaemons, companionStartCommands,
  getStatus, previewLevel, applyLevel, applyLevelTouchId, setTouchIdMode, getTouchIdState, describeLevels,
};
