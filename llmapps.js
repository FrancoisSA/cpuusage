'use strict';
// « Mode LLM » : fermer proprement les applications inutiles pour libérer de la RAM.
//
// Principes :
//   - liste des apps via `lsappinfo` (pas d'événement Apple) ; candidates : les apps du
//     Dock (« Foreground ») ET les apps tierces de la barre de menus (« UIElement »
//     installées dans /Applications ou ~/Applications, ex. Insync) ;
//   - fermeture DOUCE via NSRunningApplication.terminate (JXA) : équivaut à « Quitter »
//     du Dock, SANS autorisation « Automatisation » (qui bloquait AppleScript). Une app
//     avec un document non enregistré affiche sa propre alerte et reste ouverte.
//     Jamais de kill -9 ;
//   - liste de protection (« Garder ») : modifiable dans l'onglet Debloat et enregistrée
//     dans `llmKeepApps` (schedule.json). Tant qu'elle n'a jamais été modifiée, la liste
//     par défaut s'applique ; Finder et MacMonitor sont toujours gardés ;
//   - le renderer ne fournit aucun nom d'app : tout est calculé ici.

const { execFile } = require('child_process');

const LSAPPINFO = '/usr/bin/lsappinfo';
const OSASCRIPT = '/usr/bin/osascript';
const OPEN = '/usr/bin/open';
const QUIT_WAIT_MS = 8000;          // temps laissé aux apps pour se fermer avant de les déclarer « restées ouvertes »
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Toujours gardées, non modifiables : Finder (macOS le relance de toute façon) et
// MacMonitor (qui ne doit pas se fermer lui-même au milieu de l'opération).
const ALWAYS_KEEP = Object.freeze(['com.apple.finder', 'com.francoissalazar.macmonitor']);

// Liste « Garder » par défaut, tant que l'utilisateur ne l'a pas modifiée : outils LLM,
// éditeurs/terminaux (la session Claude Code tourne dans l'un d'eux), réseau.
const DEFAULT_KEEP_BUNDLE_IDS = Object.freeze([
  'com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders', 'com.todesktop.230313mzl4w4u92', // VS Code, Cursor
  'com.apple.Terminal', 'com.googlecode.iterm2', 'dev.warp.Warp-Stable',
  'com.anthropic.claudefordesktop',
  'app.omlx',                      // oMLX (serveur MLX)
  'com.lmstudio.app', 'ai.elementlabs.lmstudio', 'com.electron.ollama',
  'io.tailscale.ipn.macos',        // Tailscale : accès réseau au serveur
  'com.apple.ActivityMonitor',
]);

/**
 * Liste « Garder » effective.
 * @param {string[]|null|undefined} keepConfig `llmKeepApps` de schedule.json (null = jamais modifiée)
 * @returns {string[]} bundle ids (ou noms d'app, ancien format accepté)
 */
function effectiveKeepList(keepConfig) {
  return Array.isArray(keepConfig) ? keepConfig.filter(k => typeof k === 'string') : [...DEFAULT_KEEP_BUNDLE_IDS];
}

/**
 * Nouvelle liste « Garder » après un clic sur une case.
 * @param {string[]|null} keepConfig liste actuelle (null = défaut)
 * @param {{bundleId:string, name:string}} app app concernée
 * @param {boolean} keep true = garder
 * @returns {string[]} liste à enregistrer (retire aussi une ancienne entrée par nom)
 */
function updateKeepList(keepConfig, app, keep) {
  const name = String(app.name ?? '').toLowerCase();
  const list = effectiveKeepList(keepConfig).filter(k => k !== app.bundleId && k.toLowerCase() !== name);
  if (keep) list.push(app.bundleId);
  return list;
}

// Apps toujours proposées à la fermeture, MÊME réduites à la barre de menus (type
// « UIElement » pour lsappinfo, donc invisibles pour le critère « Foreground »).
// La liste de protection reste prioritaire.
const CLOSE_CATEGORIES = Object.freeze({
  navigateur: [
    'com.apple.Safari', 'com.google.Chrome', 'com.google.Chrome.canary', 'org.mozilla.firefox',
    'company.thebrowser.Browser', 'com.brave.Browser', 'com.microsoft.edgemac', 'com.operasoftware.Opera',
    'com.vivaldi.Vivaldi', 'org.chromium.Chromium', 'app.zen-browser.zen',
  ],
  messagerie: [
    'com.apple.MobileSMS', 'net.whatsapp.WhatsApp', 'desktop.WhatsApp', 'ru.keepcoder.Telegram',
    'org.whispersystems.signal-desktop', 'com.tinyspeck.slackmacgap', 'com.hnc.Discord',
    'com.microsoft.teams2', 'com.microsoft.teams', 'us.zoom.xos', 'com.apple.FaceTime',
    'com.facebook.archon', 'com.apple.mail', 'com.microsoft.Outlook',
  ],
});
const CATEGORY_BY_ID = new Map(
  Object.entries(CLOSE_CATEGORIES).flatMap(([cat, ids]) => ids.map(id => [id, cat])));

/**
 * Analyse la sortie de `lsappinfo list`.
 * @param {string} text sortie brute
 * @returns {{name:string, bundleId:string, pid:number, type:string, bundlePath:string}[]} entrées avec bundle id valide
 */
function parseLsappinfo(text) {
  const apps = [];
  for (const block of String(text).split(/^\s*\d+\)\s+/m).slice(1)) {
    const name = block.match(/^"(.*?)"\s+ASN:/)?.[1];
    const bundleId = block.match(/bundleID="([^"]+)"/)?.[1];
    const pid = parseInt(block.match(/pid\s*=\s*(\d+)/)?.[1], 10);
    const type = block.match(/type="(\w+)"/)?.[1];
    const bundlePath = block.match(/bundle path="([^"]*)"/)?.[1] ?? '';
    if (name && bundleId && Number.isInteger(pid) && type && BUNDLE_ID_RE.test(bundleId)) {
      apps.push({ name, bundleId, pid, type, bundlePath });
    }
  }
  return apps;
}

/**
 * App « tierce de la barre de menus » : UIElement installée dans /Applications ou
 * ~/Applications, et pas un assistant imbriqué dans une autre app (…app/Contents/…).
 * @param {{type:string, bundlePath?:string}} app
 * @param {string} home dossier personnel (pour ~/Applications)
 * @returns {boolean}
 */
function isThirdPartyMenuBarApp(app, home) {
  const p = app.bundlePath ?? '';
  if (app.type !== 'UIElement' || !p.endsWith('.app')) return false;
  const inApplications = p.startsWith('/Applications/') || (!!home && p.startsWith(home + '/Applications/'));
  const nested = /\.app\/Contents\//.test(p);
  return inApplications && !nested;
}

/**
 * Parmi les apps en cours, lesquelles fermer ? (fonction pure, testée)
 * @param {{name:string, bundleId:string, pid:number, type:string}[]} running
 * @param {string[]|null} [keepConfig] `llmKeepApps` (null = liste par défaut)
 * @param {string} [home] dossier personnel
 * @returns {{toClose: object[], kept: object[]}}
 */
function computeCloseList(running, keepConfig = null, home = require('os').homedir()) {
  const list = effectiveKeepList(keepConfig);
  const keepIds = new Set([...ALWAYS_KEEP, ...list]);
  const keepNames = new Set(list.map(k => k.toLowerCase()));
  const toClose = [], kept = [];
  const seen = new Set();
  for (const app of running) {
    const category = CATEGORY_BY_ID.get(app.bundleId) ?? null;
    const candidate = app.type === 'Foreground' || !!category || isThirdPartyMenuBarApp(app, home);
    if (!candidate || seen.has(app.bundleId)) continue;
    seen.add(app.bundleId);
    const protectedApp = keepIds.has(app.bundleId) || keepNames.has(app.name.toLowerCase());
    (protectedApp ? kept : toClose).push({ ...app, category, locked: ALWAYS_KEEP.includes(app.bundleId) });
  }
  return { toClose, kept };
}

function run(cmd, args, timeout) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout, stderr, err });
    });
  });
}

/**
 * Apps graphiques en cours d'exécution.
 * @returns {Promise<{name:string, bundleId:string, pid:number, type:string}[]>}
 * @throws si lsappinfo échoue
 */
async function listRunningApps() {
  const r = await run(LSAPPINFO, ['list'], 10000);
  if (!r.ok) throw new Error('[llmapps] lsappinfo a échoué: ' + (r.err?.message ?? ''));
  return parseLsappinfo(r.stdout);
}

/** Vrai si une app (bundle id) tourne encore. */
async function isRunning(bundleId) {
  return (await listRunningApps()).some(a => a.bundleId === bundleId);
}

/**
 * Demande à une app de se fermer (fermeture douce, avec ses propres alertes).
 * Utilise NSRunningApplication.terminate (comme « Quitter » du Dock) : aucune
 * autorisation « Automatisation » requise. Le bundle id est revérifié sur le pid
 * pour ne jamais fermer une autre app dont le pid aurait été réattribué.
 * @param {{bundleId:string, pid:number}} app
 * @returns {Promise<{ok:boolean, error:string}>} error : message d'osascript si refusé
 * @throws si bundleId ou pid sont invalides
 */
async function quitApp(app) {
  const { bundleId, pid } = app ?? {};
  if (typeof bundleId !== 'string' || !BUNDLE_ID_RE.test(bundleId) || !Number.isInteger(pid) || pid <= 1) {
    throw new Error('[llmapps] Bundle id ou pid invalide');
  }
  // En JXA, `terminate` s'écrit SANS parenthèses (propriété qui déclenche l'appel).
  const script = `ObjC.import('AppKit');
const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});
if (!a || ObjC.unwrap(a.bundleIdentifier) !== ${JSON.stringify(bundleId)}) { 'absent'; } else { a.terminate ? 'ok' : 'refuse'; }`;
  const r = await run(OSASCRIPT, ['-l', 'JavaScript', '-e', script], 15000);
  const out = String(r.stdout).trim();
  const ok = r.ok && out === 'ok';
  const error = ok ? '' : String(r.stderr || (r.ok ? out : r.err?.message) || '').trim();
  if (!ok && out !== 'absent') console.error(`[llmapps] terminate ${bundleId} refusé: ${error}`);
  return { ok: ok || out === 'absent', error }; // absent = déjà fermée
}

/** Vrai si l'erreur osascript signifie « automatisation non autorisée » (TCC, -1743). */
function isAutomationDenied(error) {
  return /-1743|not authorized|non autoris|pas autoris/i.test(String(error));
}

/**
 * Ferme une liste d'apps puis vérifie lesquelles sont restées ouvertes.
 * @param {{name:string, bundleId:string}[]} apps apps issues de computeCloseList
 * @returns {Promise<{closed: object[], stillOpen: object[], denied: boolean}>}
 *   denied : au moins une app a refusé faute d'autorisation Automatisation
 */
async function closeApps(apps) {
  if (apps.length === 0) return { closed: [], stillOpen: [], denied: false }; // pas d'attente inutile
  const results = await Promise.all(apps.map(a => quitApp(a)));
  await new Promise(res => setTimeout(res, QUIT_WAIT_MS));
  const running = new Set((await listRunningApps()).map(a => a.bundleId));
  return {
    closed: apps.filter(a => !running.has(a.bundleId)),
    stillOpen: apps.filter(a => running.has(a.bundleId)),
    denied: results.some(r => !r.ok && isAutomationDenied(r.error)),
  };
}

/**
 * Rouvre des apps fermées par closeApps.
 * @param {{bundleId:string}[]} apps
 * @returns {Promise<void>}
 */
async function reopenApps(apps) {
  for (const a of apps) {
    if (!BUNDLE_ID_RE.test(a.bundleId)) continue;
    await run(OPEN, ['-g', '-b', a.bundleId], 10000); // -g : sans passer l'app au premier plan
  }
}

module.exports = {
  ALWAYS_KEEP, DEFAULT_KEEP_BUNDLE_IDS, CLOSE_CATEGORIES, BUNDLE_ID_RE, effectiveKeepList, updateKeepList,
  parseLsappinfo, computeCloseList, isAutomationDenied, listRunningApps, isRunning, quitApp, closeApps, reopenApps,
};
