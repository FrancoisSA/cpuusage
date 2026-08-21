const { app, Tray, Menu, nativeImage, shell, systemPreferences, Notification, BrowserWindow, ipcMain } = require('electron');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execSync, spawn, spawnSync } = require('child_process');
const zlib = require('zlib');

// CRC32 table for PNG chunk checksums
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crcVal = Buffer.alloc(4); crcVal.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([len, typeBytes, data, crcVal]);
}
function createPNG(size, pixelFn) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const i = y * (1 + size * 4) + 1 + x * 4;
      raw[i] = r; raw[i+1] = g; raw[i+2] = b; raw[i+3] = a;
    }
  }
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(size, 0); ihdrData.writeUInt32BE(size, 4);
  ihdrData[8] = 8; ihdrData[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdrData),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

let tray = null;
let previousCpuInfo = null;

// ── Scheduler ────────────────────────────────────────────────────────────────

// En mode packagé, __dirname pointe dans le bundle .app (lecture seule).
// On utilise userData (~/Library/Application Support/cpu-monitor) pour le fichier
// de config modifiable, et on y copie le schedule.json source au premier démarrage.
// IMPORTANT : app.getPath('userData') ne peut être appelé qu'après app.whenReady(),
// donc SCHEDULE_PATH est résolu paresseusement au premier appel.
const SCHEDULE_SOURCE = path.join(__dirname, 'schedule.json');
let SCHEDULE_PATH = null;

function getSchedulePath() {
  if (!SCHEDULE_PATH) {
    SCHEDULE_PATH = path.join(app.getPath('userData'), 'schedule.json');
  }
  return SCHEDULE_PATH;
}

function ensureScheduleFile() {
  const dest = getSchedulePath();
  if (!fs.existsSync(dest)) {
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (fs.existsSync(SCHEDULE_SOURCE)) {
        fs.copyFileSync(SCHEDULE_SOURCE, dest);
      } else {
        // Aucun fichier source : créer un fichier par défaut
        fs.writeFileSync(dest, JSON.stringify({
          intervalSeconds: 30,
          cpuThreshold: null,
          ramThreshold: null,
          cycleRules: [],
          schedules: [],
          timemachinePurge: null,
          timemachineAlert: null,
          focusProfiles: {}
        }, null, 2));
      }
    } catch (err) {
      console.error('[scheduler] Impossible de créer schedule.json:', err.message);
    }
  }
}

/** Charge la config depuis schedule.json ; retourne des valeurs par défaut en cas d'erreur */
function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(getSchedulePath(), 'utf8'));
    return {
      intervalSeconds:  raw.intervalSeconds  ?? 30,
      ramThreshold:     raw.ramThreshold     ?? null,
      cpuThreshold:     raw.cpuThreshold     ?? null,
      schedules:        Array.isArray(raw.schedules) ? raw.schedules : [],
      cycleRules:       Array.isArray(raw.cycleRules) ? raw.cycleRules : [],
      timemachinePurge: raw.timemachinePurge ?? null,
      timemachineAlert: raw.timemachineAlert ?? null,
    };
  } catch {
    return { intervalSeconds: 30, ramThreshold: null, cpuThreshold: null, schedules: [], cycleRules: [], timemachinePurge: null, timemachineAlert: null };
  }
}

/** "HH:MM" de l'instant présent */
function currentHHMM() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

// ── Horaires fixes ────────────────────────────────────────────────────────────

const firedToday = new Set();

function runTimeScheduler(schedules) {
  const hhmm = currentHHMM();
  const today = new Date().toDateString();

  // Réinitialise le journal à minuit
  if (runTimeScheduler._lastDay !== today) {
    firedToday.clear();
    runTimeScheduler._lastDay = today;
  }

  for (const rule of schedules) {
    if (!rule.app || !rule.action || !rule.time) continue;
    const key = `${today}|${rule.time}|${rule.app}|${rule.action}`;
    if (rule.time === hhmm && !firedToday.has(key)) {
      firedToday.add(key);
      if (rule.action === 'open')  spawn('open',  ['-a', rule.app]);
      if (rule.action === 'close') spawn('pkill', ['-x', rule.app]);
    }
  }
}

// ── Redémarrages différés ─────────────────────────────────────────────────────
//
// Les règles cycliques et les seuils CPU/RAM tuent une app puis programment son
// redémarrage via setTimeout. Ces timers doivent être annulables : sinon un
// redémarrage armé juste avant l'entrée en mode Focus se déclenche PENDANT le
// focus et relance une app que l'utilisateur voulait garder fermée (ex. Insync).
const pendingRestarts = new Set();

/**
 * Programme le redémarrage différé d'une app, en gardant une poignée annulable.
 * Le redémarrage est ignoré si un mode Focus est actif au moment où il se déclenche.
 * @param {number} delayMs - Délai avant redémarrage.
 * @param {() => void} onFire - Action de redémarrage (open + éventuel changement d'état).
 */
function scheduleRestart(delayMs, onFire) {
  const t = setTimeout(() => {
    pendingRestarts.delete(t);
    if (focusState.active) return; // mode Focus : on n'auto-relance pas
    onFire();
  }, delayMs);
  pendingRestarts.add(t);
  return t;
}

/** Annule tous les redémarrages différés en attente et réarme les seuils. */
function cancelPendingRestarts() {
  for (const t of pendingRestarts) clearTimeout(t);
  pendingRestarts.clear();
  // Sans ce reset, les machines à états resteraient bloquées en
  // 'triggered'/'restarting' et cesseraient de surveiller après le focus.
  cpuThresholdState = 'watching';
  ramThresholdState = 'watching';
}

// ── Règles cycliques (toutes les N minutes) ───────────────────────────────────

// Suivi : appName -> timestamp du dernier kill
const cycleLastKill = new Map();

function runCycleRules(cycleRules) {
  const now = Date.now();
  for (const rule of cycleRules) {
    const { app, everyMinutes = 60, restartAfterMinutes = 2 } = rule;
    if (!app || !everyMinutes) continue;

    const lastKill = cycleLastKill.get(app) ?? 0;
    const elapsed = (now - lastKill) / 60000; // en minutes

    if (elapsed >= everyMinutes) {
      cycleLastKill.set(app, now);
      spawn('pkill', ['-x', app]);
      scheduleRestart(restartAfterMinutes * 60 * 1000, () => spawn('open', ['-a', app]));
    }
  }
}

// ── Seuil CPU ─────────────────────────────────────────────────────────────────

let cpuThresholdState = 'watching';

function getAppCpuPct(appName) {
  try {
    const out = execSync(
      `ps -A -o %cpu=,comm= | grep -i "${appName}" | grep -v grep`,
      { timeout: 900 }
    ).toString().trim();
    return out.split('\n').reduce((sum, line) => {
      const m = line.trim().match(/^([\d.,]+)/);
      return sum + (m ? parseFloat(m[1].replace(',', '.')) : 0);
    }, 0);
  } catch {
    return 0;
  }
}

function runCpuThreshold(cfg) {
  if (!cfg) return;

  const { pct, app, restartAfterMinutes = 5 } = cfg;
  if (!app || !pct) return;

  const usedPct = getAppCpuPct(app);

  if (cpuThresholdState === 'watching' && usedPct >= pct) {
    cpuThresholdState = 'triggered';
    spawn('pkill', ['-x', app]);

    scheduleRestart(restartAfterMinutes * 60 * 1000, () => {
      spawn('open', ['-a', app]);
      cpuThresholdState = 'restarting';
    });

  } else if (cpuThresholdState === 'restarting' && usedPct < pct) {
    cpuThresholdState = 'watching';
  }
}

// ── Seuil RAM ─────────────────────────────────────────────────────────────────

// États possibles : 'watching' | 'triggered' | 'restarting'
let ramThresholdState = 'watching';

function runRamThreshold(cfg) {
  if (!cfg) return;

  const { mb, app, restartAfterMinutes = 10 } = cfg;
  if (!app || !mb) return;

  const usedMB = getMemoryUsedMB();

  if (ramThresholdState === 'watching' && usedMB >= mb) {
    // Seuil dépassé : stopper l'app et programmer le redémarrage
    ramThresholdState = 'triggered';
    spawn('pkill', ['-x', app]);

    scheduleRestart(restartAfterMinutes * 60 * 1000, () => {
      spawn('open', ['-a', app]);
      // Repasse en veille seulement quand la RAM est redescendue (vérifié au prochain tick)
      ramThresholdState = 'restarting';
    });

  } else if (ramThresholdState === 'restarting' && usedMB < mb) {
    // RAM redescendue après redémarrage : on surveille à nouveau
    ramThresholdState = 'watching';
  }
}

// ── Purge des snapshots locaux Time Machine ───────────────────────────────────
//
// `tmutil thinlocalsnapshots` exige les droits root. On ne peut PAS taper de mot
// de passe depuis une app menubar (pas de TTY), donc deux mécanismes se combinent :
//   1. Une règle sudoers dédiée (NOPASSWD) limitée AU SEUL sous-verbe
//      « tmutil thinlocalsnapshots » — cf. /etc/sudoers.d/cpumonitor-tmpurge.
//   2. Un prompt Touch ID (systemPreferences.promptTouchID) qui confirme la
//      présence de l'utilisateur avant chaque purge.
// La commande est FIGÉE ici (jamais lue telle quelle depuis le JSON) pour qu'un
// schedule.json altéré ne puisse pas détourner le NOPASSWD vers autre chose.

let purgeState = 'idle';        // 'idle' | 'prompting' | 'running' : évite prompts/exécutions concurrents
let purgeFiredDay = null;       // jour (toDateString) de la dernière purge planifiée déclenchée

/**
 * Purge les snapshots locaux Time Machine après authentification Touch ID.
 * @param {number} reclaimBytes  Octets à tenter de libérer (défaut 100 Go)
 * @param {number} urgency       Niveau d'urgence 1–4 (4 = le plus agressif)
 * @returns {Promise<void>}
 * @throws  jamais — les erreurs sont loguées et propagées via le code de sortie
 */
async function purgeTimemachineSnapshots(reclaimBytes = 100000000000, urgency = 4) {
  if (purgeState !== 'idle') return; // un prompt ou une purge est déjà en cours

  // On verrouille dès maintenant : sinon un second clic pendant l'attente Touch ID
  // (le prompt est asynchrone) empilerait un deuxième dialogue.
  purgeState = 'prompting';

  // Gate Touch ID : on ne poursuit que si l'utilisateur s'authentifie.
  try {
    if (systemPreferences.canPromptTouchID && systemPreferences.canPromptTouchID()) {
      await systemPreferences.promptTouchID('purger les snapshots locaux Time Machine');
    } else {
      throw new Error('Touch ID indisponible sur cette machine');
    }
  } catch (err) {
    purgeState = 'idle';
    console.error('[tmpurge] Authentification Touch ID refusée ou impossible: ' + err.message);
    return;
  }

  // Assainissement : on n'accepte que des valeurs numériques attendues.
  const bytes = Number.isInteger(reclaimBytes) && reclaimBytes > 0 ? String(reclaimBytes) : '100000000000';
  const level = [1, 2, 3, 4].includes(urgency) ? String(urgency) : '4';

  purgeState = 'running';
  const child = spawn('/usr/bin/sudo',
    ['-n', '/usr/bin/tmutil', 'thinlocalsnapshots', '/', bytes, level]);

  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  child.on('error', (err) => {
    purgeState = 'idle';
    console.error('[tmpurge] Impossible de lancer sudo: ' + err.message);
  });
  child.on('close', (code) => {
    purgeState = 'idle';
    if (code !== 0) {
      console.error(`[tmpurge] Échec (code ${code}): ${stderr.trim() || 'sudoers non configuré ?'}`);
    }
  });
}

/** Déclenche la purge planifiée une seule fois par jour à l'heure configurée */
function runTimemachinePurge(cfg) {
  if (!cfg || cfg.enabled !== true) return;

  const { time, reclaimBytes, urgency } = cfg;
  if (!/^\d{2}:\d{2}$/.test(time || '')) return;

  const today = new Date().toDateString();
  if (time === currentHHMM() && purgeFiredDay !== today && purgeState === 'idle') {
    purgeFiredDay = today; // marque avant l'appel async pour éviter un double-déclenchement
    purgeTimemachineSnapshots(reclaimBytes, urgency);
  }
}

// ── Alerte : sauvegarde Time Machine trop ancienne ────────────────────────────
//
// On lit la dernière date de sauvegarde RÉUSSIE dans le plist système
// /Library/Preferences/com.apple.TimeMachine.plist (lisible sans root).
// IMPORTANT : on ne se fie qu'aux clés `SnapshotDates` (sauvegardes destination
// abouties). On ignore volontairement `StableLocalSnapshotDate` /
// `ReferenceLocalSnapshotDate` (snapshots APFS LOCAUX, créés même disque de
// sauvegarde débranché → masqueraient une sauvegarde en retard) et `AttemptDates`
// (inclut les tentatives échouées).

const TM_CHECK_THROTTLE_MS = 30 * 60 * 1000; // relit le plist au plus toutes les 30 min
let tmBackupCache = { checkedAt: 0, lastBackup: null }; // lastBackup : Date | null
let tmAlertNotifiedDay = null;                          // évite de re-notifier plusieurs fois par jour

/**
 * Extrait la date de la dernière sauvegarde Time Machine réussie.
 * @returns {Date|null} date la plus récente parmi toutes les destinations, ou null
 */
function readLastTimemachineBackup() {
  try {
    const out = execSync(
      'defaults read /Library/Preferences/com.apple.TimeMachine 2>/dev/null',
      { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }
    ).toString();

    let latest = null;
    // N'inspecte QUE le contenu des blocs `SnapshotDates = ( ... )`.
    const blockRe = /SnapshotDates\s*=\s*\(([^)]*)\)/g;
    const dateRe = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})/g;
    let block;
    while ((block = blockRe.exec(out)) !== null) {
      let d;
      while ((d = dateRe.exec(block[1])) !== null) {
        const iso = `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}${d[7]}:${d[8]}`;
        const parsed = new Date(iso);
        if (!isNaN(parsed) && (!latest || parsed > latest)) latest = parsed;
      }
      dateRe.lastIndex = 0;
    }
    return latest;
  } catch (err) {
    console.error('[tmalert] Lecture de la dernière sauvegarde impossible: ' + err.message);
    return null;
  }
}

/** Met à jour le cache (throttlé, car `defaults read` coûte cher) et le retourne */
function refreshTimemachineBackup() {
  const now = Date.now();
  if (tmBackupCache.checkedAt === 0 || now - tmBackupCache.checkedAt >= TM_CHECK_THROTTLE_MS) {
    tmBackupCache = { checkedAt: now, lastBackup: readLastTimemachineBackup() };
  }
  return tmBackupCache.lastBackup;
}

/** Formatte l'ancienneté d'une date en « 12 min » / « 5 h » / « 3 j » */
function formatBackupAge(date) {
  const min = Math.floor((Date.now() - date.getTime()) / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} j`;
}

/** Notifie une fois par jour si la dernière sauvegarde dépasse le seuil configuré */
function runTimemachineAlert(cfg) {
  if (!cfg || cfg.enabled !== true) return;

  const maxAgeDays = Number(cfg.maxAgeDays) > 0 ? Number(cfg.maxAgeDays) : 2;
  const last = refreshTimemachineBackup();
  const stale = !last || (Date.now() - last.getTime()) > maxAgeDays * 86400000;
  if (!stale) return;

  const today = new Date().toDateString();
  if (tmAlertNotifiedDay === today) return; // déjà notifié aujourd'hui
  tmAlertNotifiedDay = today;

  const body = last
    ? `Dernière sauvegarde il y a ${formatBackupAge(last)} (seuil : ${maxAgeDays} j). Vérifie ta destination Time Machine.`
    : `Aucune sauvegarde Time Machine détectée. Vérifie ta configuration.`;

  if (Notification.isSupported()) {
    new Notification({ title: '⚠️ Time Machine en retard', body }).show();
  } else {
    console.error('[tmalert] ' + body);
  }
}

/** Ligne de statut pour le menu (null si l'alerte est désactivée) */
function timemachineStatusLabel(cfg) {
  if (!cfg || cfg.enabled !== true) return null;
  const maxAgeDays = Number(cfg.maxAgeDays) > 0 ? Number(cfg.maxAgeDays) : 2;
  const last = tmBackupCache.lastBackup; // valeur en cache (rafraîchie par le scheduler)
  if (!last) return '  ⚠️ Time Machine : aucune sauvegarde détectée';
  const stale = (Date.now() - last.getTime()) > maxAgeDays * 86400000;
  return `  ${stale ? '⚠️' : '✅'} Time Machine : dernière il y a ${formatBackupAge(last)}`;
}

// ── Panneau popover ───────────────────────────────────────────────────────────

let panelWindow    = null;
let panelProcsTimer = null;

// Cache mis à jour par le timer 1s de la tray — pushStats() le lit sans appeler getCpuLoad()
let latestCpuPct = 0, latestMemPct = 0;
let latestRamUsedMB = 0, latestRamFreeMB = 0, latestRamTotalMB = 0;

function createPanelWindow() {
  panelWindow = new BrowserWindow({
    width: 380, height: 580,
    show: false, frame: false, resizable: false,
    alwaysOnTop: true, skipTaskbar: true, type: 'panel',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  panelWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  panelWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  panelWindow.on('blur',   () => { if (panelWindow?.isVisible()) panelWindow.hide(); });
  panelWindow.on('closed', () => { panelWindow = null; });
}

function togglePanel() {
  if (!panelWindow || panelWindow.isDestroyed()) createPanelWindow();
  if (panelWindow.isVisible()) { panelWindow.hide(); stopPushIntervals(); return; }

  const tb = tray.getBounds();
  const wb = panelWindow.getBounds();
  panelWindow.setPosition(
    Math.round(tb.x + tb.width / 2 - wb.width / 2),
    Math.max(tb.y + tb.height + 4, 0)
  );
  panelWindow.show();
  panelWindow.focus();
  startPushIntervals();
  pushAll();
}

function startPushIntervals() {
  // Les stats CPU/RAM sont poussées depuis le timer 1s de la tray (Fix: évite double getCpuLoad)
  if (!panelProcsTimer) panelProcsTimer = setInterval(() => { if (panelWindow?.isVisible()) pushProcs(); }, 3000);
}
function stopPushIntervals() {
  clearInterval(panelProcsTimer); panelProcsTimer = null;
}

// ── Carte des LaunchAgents ────────────────────────────────────────────────────

let launchAgentMap = new Map(); // processName → launchctlLabel
let guiAppPids     = new Set();

function buildLaunchAgentMap() {
  launchAgentMap.clear();
  for (const dir of ['/System/Library/LaunchAgents', '/Library/LaunchAgents']) {
    try {
      fs.readdirSync(dir).filter(f => f.endsWith('.plist')).forEach(file => {
        const label = file.slice(0, -6);
        const name  = label.split('.').pop();
        if (!launchAgentMap.has(name)) launchAgentMap.set(name, label);
      });
    } catch {}
  }
}

function refreshGuiAppPids() {
  // spawn non-bloquant : osascript peut prendre ~500 ms, on ne veut pas freezer la tray
  const child = spawn('osascript', ['-e',
    'tell application "System Events" to get unix id of every process where background only is false'
  ]);
  let out = '';
  child.stdout.on('data', d => { out += d.toString(); });
  child.on('close', code => {
    if (code === 0) {
      guiAppPids = new Set(out.trim().split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n)));
    }
    // En cas d'erreur on conserve l'ancien set — pas grave, juste un badge de catégorie
  });
  child.on('error', () => {}); // osascript indisponible — on garde le set existant
}

// ── Gestion des processus ─────────────────────────────────────────────────────

function getProcessList() {
  try {
    const out = execSync('ps -A -o pid=,stat=,rss=,pcpu=,user=,comm=',
      { timeout: 1500, maxBuffer: 4 * 1024 * 1024 }).toString().trim();
    const currentUser = os.userInfo().username;
    const result = [];
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const [, pidStr, stat, rssStr, cpuStr, user, fullCmd] = m;
      const pid    = parseInt(pidStr);
      const ramMB  = Math.round(parseInt(rssStr) / 1024);
      const cpuPct = parseFloat(cpuStr);
      if (ramMB < 5 && cpuPct === 0) continue;
      const name       = fullCmd.split('/').pop();
      const suspended  = stat.includes('T');
      const canControl = user === currentUser;
      let category = 'other', launchctlLabel = null;
      if (guiAppPids.has(pid)) {
        category = 'app';
      } else if (canControl) {
        const label = launchAgentMap.get(name);
        if (label) { category = 'agent'; launchctlLabel = label; }
        else category = 'user';
      }
      result.push({ pid, name, ramMB, cpuPct, category, suspended, canControl, launchctlLabel });
    }
    return result.sort((a, b) => b.ramMB - a.ramMB);
  } catch { return []; }
}

function closeProcess(pid, label) {
  if (label) {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { timeout: 3000 });
  } else {
    spawnSync('kill', ['-TERM', String(pid)], { timeout: 1000 });
  }
}
function suspendProcess(pid) { spawnSync('kill', ['-STOP', String(pid)], { timeout: 1000 }); }
function resumeProcess(pid)  { spawnSync('kill', ['-CONT', String(pid)], { timeout: 1000 }); }

// ── Profils Focus ─────────────────────────────────────────────────────────────
//
// Format schedule.json :
//   "focusProfiles": { "LLM local": { "apps": [...], "daemons": [...] } }
// Migration auto depuis l'ancien format "focusMode" / "focusModeDaemons".

let focusState = { active: false, profileName: null, closedApps: [], bootedDaemons: [] };

function findLaunchAgentPlist(label) {
  for (const dir of ['/System/Library/LaunchAgents', '/Library/LaunchAgents',
                     path.join(os.homedir(), 'Library', 'LaunchAgents')]) {
    const p = path.join(dir, `${label}.plist`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function loadFocusProfiles() {
  try {
    const raw = JSON.parse(fs.readFileSync(getSchedulePath(), 'utf8'));
    if (raw.focusProfiles && typeof raw.focusProfiles === 'object') return raw.focusProfiles;
    // Migration v1.x → v2
    if (Array.isArray(raw.focusMode) || Array.isArray(raw.focusModeDaemons)) {
      return { 'Défaut': { apps: raw.focusMode ?? [], daemons: raw.focusModeDaemons ?? [] } };
    }
    return {};
  } catch { return {}; }
}

function saveFocusProfiles(profiles) {
  try {
    const p   = getSchedulePath();
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    raw.focusProfiles = profiles;
    fs.writeFileSync(p, JSON.stringify(raw, null, 2));
  } catch (err) { console.error('[focusMode] Sauvegarde impossible: ' + err.message); }
}

function getFocusStatePayload() {
  return { ...focusState, profiles: loadFocusProfiles() };
}

function activateProfile(name) {
  if (focusState.active) return;
  const profile = loadFocusProfiles()[name];
  if (!profile) return;
  const apps    = Array.isArray(profile.apps)    ? profile.apps                            : [];
  const daemons = Array.isArray(profile.daemons) ? profile.daemons.filter(isValidLabel)   : [];

  const closedApps = apps.filter(a => spawnSync('pgrep', ['-xi', a], { timeout: 500 }).status === 0);
  closedApps.forEach(a => spawn('pkill', ['-x', a]));

  const uid = String(process.getuid());
  const bootedDaemons = daemons.filter(label => {
    return spawnSync('launchctl', ['bootout', `gui/${uid}/${label}`], { timeout: 3000 }).status === 0;
  });

  stopScheduler();
  focusState = { active: true, profileName: name, closedApps, bootedDaemons };
  pushFocusState();
}

function deactivateProfile() {
  if (!focusState.active) return;
  focusState.closedApps.forEach(a => spawn('open', ['-a', a]));
  const uid = String(process.getuid());
  focusState.bootedDaemons.forEach(label => {
    const plist = findLaunchAgentPlist(label);
    if (plist) spawn('launchctl', ['bootstrap', `gui/${uid}`, plist]);
    else console.error(`[focusMode] plist introuvable pour ${label}`);
  });
  focusState = { active: false, profileName: null, closedApps: [], bootedDaemons: [] };
  startScheduler();
  pushFocusState();
}

// ── Push data vers le renderer ────────────────────────────────────────────────

function pushStats() {
  if (!panelWindow?.webContents) return;
  panelWindow.webContents.send('system:stats', {
    cpuPct:     latestCpuPct,
    ramPct:     latestMemPct,
    ramUsedMB:  latestRamUsedMB,
    ramFreeMB:  latestRamFreeMB,
    ramTotalMB: latestRamTotalMB,
  });
}

function pushProcs() {
  if (!panelWindow?.webContents) return;
  panelWindow.webContents.send('process:list', getProcessList());
}

function pushFocusState() {
  if (!panelWindow?.webContents) return;
  panelWindow.webContents.send('focus:state', getFocusStatePayload());
}

function pushScheduler() {
  if (!panelWindow?.webContents) return;
  const { schedules, cycleRules, cpuThreshold, ramThreshold, intervalSeconds } = loadConfig();
  panelWindow.webContents.send('scheduler:summary', { schedules, cycleRules, cpuThreshold, ramThreshold, intervalSeconds });
}

function pushTmStatus() {
  if (!panelWindow?.webContents) return;
  const { timemachinePurge, timemachineAlert } = loadConfig();
  const last = tmBackupCache.lastBackup;
  panelWindow.webContents.send('tm:status', {
    lastBackupAge: last ? formatBackupAge(last) : null,
    stale: !last || (Date.now() - last.getTime()) > (timemachineAlert?.maxAgeDays ?? 2) * 86400000,
    purgeEnabled: timemachinePurge?.enabled ?? false,
    nextPurge:    timemachinePurge?.time    ?? null,
    alertEnabled: timemachineAlert?.enabled ?? false,
    maxAgeDays:   timemachineAlert?.maxAgeDays ?? 2,
  });
}

function pushAll() {
  pushStats();
  pushProcs();
  pushFocusState();
  pushScheduler();
  pushTmStatus();
}

// ── Handlers IPC ──────────────────────────────────────────────────────────────

// Seuls les labels de forme "com.apple.suggestd" sont acceptés pour launchctl bootout/bootstrap.
// Défense en profondeur : même si le renderer est compromis, on ne peut pas passer une
// commande arbitraire via un label malformé.
const LABEL_RE = /^[a-zA-Z0-9._-]+$/;
const isValidLabel = (l) => typeof l === 'string' && LABEL_RE.test(l);

function setupIpcHandlers() {
  ipcMain.handle('data:request', () => { pushAll(); return null; });

  ipcMain.handle('process:close',   (_, { pid, label }) => { closeProcess(pid, label ?? null); setTimeout(pushProcs, 800); return null; });
  ipcMain.handle('process:suspend', (_, { pid })        => { suspendProcess(pid); setTimeout(pushProcs, 500); return null; });
  ipcMain.handle('process:resume',  (_, { pid })        => { resumeProcess(pid);  setTimeout(pushProcs, 500); return null; });

  ipcMain.handle('focus:activate',  (_, { name })       => { activateProfile(name); return null; });
  ipcMain.handle('focus:deactivate',()                  => { deactivateProfile();   return null; });

  ipcMain.handle('focus:create', (_, { name, apps, daemons }) => {
    if (!name?.trim()) return null;
    const profiles = loadFocusProfiles();
    profiles[name.trim()] = { apps: apps ?? [], daemons: (daemons ?? []).filter(isValidLabel) };
    saveFocusProfiles(profiles);
    pushFocusState();
    return null;
  });
  ipcMain.handle('focus:update', (_, { name, profile }) => {
    if (!name?.trim()) return null;
    const profiles = loadFocusProfiles();
    profiles[name] = { apps: profile.apps ?? [], daemons: (profile.daemons ?? []).filter(isValidLabel) };
    saveFocusProfiles(profiles);
    pushFocusState();
    return null;
  });
  ipcMain.handle('focus:delete', (_, { name }) => {
    const profiles = loadFocusProfiles();
    delete profiles[name];
    saveFocusProfiles(profiles);
    pushFocusState();
    return null;
  });

  ipcMain.handle('open:schedule', () => { spawn('open', [getSchedulePath()]); return null; });
}

// ── Tick principal ────────────────────────────────────────────────────────────

let schedulerTimer = null;

function stopScheduler() {
  if (schedulerTimer) { clearInterval(schedulerTimer); schedulerTimer = null; }
  // Annule aussi les redémarrages déjà armés : sinon ils relanceraient une app
  // pendant le mode Focus (activateProfile appelle stopScheduler).
  cancelPendingRestarts();
}

/** Démarre (ou redémarre) le scheduler avec l'intervalle lu dans la config */
function startScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);

  const cfg = loadConfig();
  const interval = Math.max(10, cfg.intervalSeconds) * 1000;

  schedulerTimer = setInterval(() => {
    const fresh = loadConfig();
    runTimeScheduler(fresh.schedules);
    runCycleRules(fresh.cycleRules);
    runCpuThreshold(fresh.cpuThreshold);
    runRamThreshold(fresh.ramThreshold);
    runTimemachinePurge(fresh.timemachinePurge);
    runTimemachineAlert(fresh.timemachineAlert);
  }, interval);

  // Tick immédiat
  runTimeScheduler(cfg.schedules);
  runTimemachineAlert(cfg.timemachineAlert); // renseigne le cache dès le démarrage
}

// ── Résumé pour le menu ───────────────────────────────────────────────────────

function nextEventsLabel() {
  const { schedules, ramThreshold, cpuThreshold, cycleRules, intervalSeconds, timemachinePurge } = loadConfig();
  const lines = [];

  if (timemachinePurge?.enabled && timemachinePurge?.time) {
    const gb = Math.round((timemachinePurge.reclaimBytes ?? 100000000000) / 1e9);
    lines.push(`  🧹 ${timemachinePurge.time}  purge snapshots TM (~${gb} Go, Touch ID)`);
  }

  for (const rule of cycleRules) {
    if (!rule.app || !rule.everyMinutes) continue;
    const lastKill = cycleLastKill.get(rule.app) ?? 0;
    const nextInMin = Math.max(0, Math.round(rule.everyMinutes - (Date.now() - lastKill) / 60000));
    lines.push(`  ↺ ${rule.app} toutes les ${rule.everyMinutes} min (prochain : ${nextInMin} min)`);
  }

  if (cpuThreshold?.app && cpuThreshold?.pct) {
    const stateLabel = { watching: '👁 surveillance', triggered: '⏹ stoppée', restarting: '⏳ redémarrage' }[cpuThresholdState] ?? '';
    lines.push(`  CPU > ${cpuThreshold.pct}% → relance ${cpuThreshold.app} (${stateLabel})`);
  }

  if (ramThreshold?.app && ramThreshold?.mb) {
    const stateLabel = { watching: '👁 surveillance', triggered: '⏹ stoppée', restarting: '⏳ redémarrage' }[ramThresholdState] ?? '';
    lines.push(`  RAM > ${ramThreshold.mb} MB → relance ${ramThreshold.app} (${stateLabel})`);
  }

  if (!schedules.length && !lines.length) return [`  Aucune règle définie`, `  Intervalle : ${intervalSeconds}s`];

  const hhmm = currentHHMM();
  const sorted = [...schedules]
    .filter(r => r.app && r.action && r.time)
    .sort((a, b) => {
      const af = a.time >= hhmm ? a.time : '99:' + a.time;
      const bf = b.time >= hhmm ? b.time : '99:' + b.time;
      return af.localeCompare(bf);
    })
    .slice(0, 3)
    .map(r => `  ${r.time}  ${r.action === 'open' ? '▶' : '■'}  ${r.app}`);

  return [...lines, ...sorted, `  Intervalle : ${intervalSeconds}s`];
}

function getCpuLoad() {
  const cpus = os.cpus();

  if (!previousCpuInfo) {
    previousCpuInfo = cpus;
    return 0;
  }

  let totalIdle = 0;
  let totalTick = 0;

  cpus.forEach((cpu, i) => {
    const prev = previousCpuInfo[i];
    for (const type in cpu.times) {
      totalTick += cpu.times[type] - (prev.times[type] || 0);
    }
    totalIdle += cpu.times.idle - prev.times.idle;
  });

  previousCpuInfo = cpus;

  const load = 1 - totalIdle / totalTick;
  return Math.max(0, Math.min(1, load));
}

// Returns an interpolated color between two hex colors
function lerpColor(a, b, t) {
  const ah = parseInt(a.slice(1), 16);
  const bh = parseInt(b.slice(1), 16);
  const ar = (ah >> 16) & 0xff, ag = (ah >> 8) & 0xff, ab = ah & 0xff;
  const br = (bh >> 16) & 0xff, bg = (bh >> 8) & 0xff, bb = bh & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const b2 = Math.round(ab + (bb - ab) * t);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b2).toString(16).slice(1)}`;
}

// Thresholds: 0–40% green, 40–70% orange, 70–100% red
function getColor(load) {
  if (load < 0.4) {
    return lerpColor('#00CC44', '#FF8800', load / 0.4);
  } else if (load < 0.7) {
    return lerpColor('#FF8800', '#FF2222', (load - 0.4) / 0.3);
  }
  return '#FF2222';
}

function getMemoryLoad() {
  return (os.totalmem() - os.freemem()) / os.totalmem();
}

function getMemoryUsedMB() {
  return Math.round((os.totalmem() - os.freemem()) / 1024 / 1024);
}

function colorToRgb(hex) {
  return [parseInt(hex.slice(1,3),16), parseInt(hex.slice(3,5),16), parseInt(hex.slice(5,7),16)];
}

function createBarsIcon(cpuLoad, memLoad) {
  const size = 22;
  const barH = 16; // inner fill height (y 3–18)
  const cpuFill = Math.round(cpuLoad * barH);
  const memFill = Math.round(memLoad * barH);
  const [cr, cg, cb] = colorToRgb(getColor(cpuLoad));
  const [mr, mg, mb] = colorToRgb(getColor(memLoad));
  const border = [160, 160, 160, 200];
  const bg     = [60, 60, 60, 80];
  const empty  = [0, 0, 0, 0];

  // CPU bar:  x 3–9,  RAM bar: x 12–18,  both y 2–19
  const buf = createPNG(size, (x, y) => {
    const inCpu = x >= 3  && x <= 9  && y >= 2 && y <= 19;
    const inMem = x >= 12 && x <= 18 && y >= 2 && y <= 19;

    if (inCpu) {
      if (x === 3 || x === 9 || y === 2 || y === 19) return border;
      return y >= (19 - cpuFill) ? [cr, cg, cb, 255] : bg;
    }
    if (inMem) {
      if (x === 12 || x === 18 || y === 2 || y === 19) return border;
      return y >= (19 - memFill) ? [mr, mg, mb, 255] : bg;
    }
    return empty;
  });
  return nativeImage.createFromBuffer(buf);
}

function basename(path) {
  return path.split('/').pop();
}

function getTopCpuProcesses() {
  try {
    const out = execSync(
      "ps -A -o %cpu=,comm= | sort -rn | head -6",
      { timeout: 900 }
    ).toString().trim();
    return out.split('\n').map(line => {
      const match = line.trim().match(/^([\d.,]+)\s+(.+\S)/);
      if (!match) return null;
      const pct = parseFloat(match[1].replace(',', '.'));
      return pct > 0 ? { name: basename(match[2]), pct } : null;
    }).filter(Boolean).slice(0, 3);
  } catch {
    return [];
  }
}

function getTopMemProcesses() {
  try {
    const out = execSync(
      "ps -A -o rss=,comm= | sort -rn | head -3",
      { timeout: 900 }
    ).toString().trim();
    return out.split('\n').map(line => {
      const match = line.trim().match(/^(\d+)\s+(.+\S)/);
      return match ? { name: basename(match[2]), mb: Math.round(parseInt(match[1]) / 1024) } : null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function updateMenu(topCpu, topMem, cpuPct, memPct) {
  const cpuItems = topCpu.length
    ? topCpu.map((p, i) => ({ label: `  ${i + 1}. ${p.name}  (${p.pct.toFixed(1)}%)`, enabled: false }))
    : [{ label: '  —', enabled: false }];

  const memItems = topMem.length
    ? topMem.map((p, i) => ({ label: `  ${i + 1}. ${p.name}  (${p.mb} MB)`, enabled: false }))
    : [{ label: '  —', enabled: false }];

  const scheduleLines = nextEventsLabel().map(l => ({ label: l, enabled: false }));

  const cfg = loadConfig();
  const tmStatus = timemachineStatusLabel(cfg.timemachineAlert);
  const tmItems = tmStatus
    ? [{ type: 'separator' }, { label: tmStatus, enabled: false }]
    : [];

  const profiles     = loadFocusProfiles();
  const profileNames = Object.keys(profiles);
  let focusItems;
  if (!profileNames.length) {
    focusItems = [{ label: '⚡ Focus (ouvrir MacMonitor pour créer un profil)', enabled: false }];
  } else if (focusState.active) {
    const parts = [];
    if (focusState.closedApps.length)    parts.push(`${focusState.closedApps.length} app(s)`);
    if (focusState.bootedDaemons.length) parts.push(`${focusState.bootedDaemons.length} daemon(s)`);
    focusItems = [
      { label: `■ Focus actif : « ${focusState.profileName} » — ${parts.join(', ')}`, enabled: false },
      { label: '↩ Désactiver le mode focus', click: () => deactivateProfile() },
    ];
  } else {
    focusItems = profileNames.map(name => ({
      label: `⚡ ${name}`,
      click: () => activateProfile(name),
    }));
  }

  const menu = Menu.buildFromTemplate([
    { label: `CPU: ${cpuPct}%   RAM: ${memPct}%`, enabled: false },
    { type: 'separator' },
    { label: 'Top CPU', enabled: false },
    ...cpuItems,
    { type: 'separator' },
    { label: 'Top RAM', enabled: false },
    ...memItems,
    { type: 'separator' },
    { label: 'Horaires programmés', enabled: false },
    ...scheduleLines,
    { label: '  Modifier les horaires…', click: () => spawn('open', [getSchedulePath()]) },
    ...tmItems,
    { type: 'separator' },
    ...focusItems,
    { type: 'separator' },
    { label: 'Purger les snapshots Time Machine (Touch ID)…', click: () => {
        const { timemachinePurge } = loadConfig();
        purgeTimemachineSnapshots(
          timemachinePurge?.reclaimBytes ?? 100000000000,
          timemachinePurge?.urgency ?? 4
        );
      } },
    { type: 'separator' },
    { label: 'Ouvrir le Moniteur d\'activité', click: () => spawn('open', ['-a', 'Activity Monitor']) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
}

app.whenReady().then(() => {
  ensureScheduleFile();

  // Hide from the Dock — this is a pure menubar app
  if (app.dock) app.dock.hide();

  // Launch at login
  app.setLoginItemSettings({ openAtLogin: true });

  // Establish a baseline CPU reading
  getCpuLoad();

  tray = new Tray(createBarsIcon(0, 0));
  tray.setToolTip('MacMonitor — chargement…');

  // Clic gauche → panneau popover
  tray.on('click', () => togglePanel());

  // Clic droit → menu contextuel compact
  tray.on('right-click', () => {
    const topCpu = getTopCpuProcesses();
    const topMem = getTopMemProcesses();
    updateMenu(topCpu, topMem, latestCpuPct, latestMemPct);
    tray.popUpContextMenu();
  });

  // Panneau, IPC, carte des LaunchAgents
  setupIpcHandlers();
  createPanelWindow();
  buildLaunchAgentMap();
  refreshGuiAppPids();
  setInterval(refreshGuiAppPids, 5000);

  // Scheduler
  startScheduler();

  // Mise à jour icône, tooltip et cache stats — source unique de getCpuLoad()
  setInterval(() => {
    const cpuLoad = getCpuLoad();
    const total   = os.totalmem();
    const free    = os.freemem();
    const memLoad = 1 - free / total;

    latestCpuPct    = Math.round(cpuLoad * 100);
    latestMemPct    = Math.round(memLoad * 100);
    latestRamUsedMB = Math.round((total - free) / 1024 / 1024);
    latestRamFreeMB = Math.round(free / 1024 / 1024);
    latestRamTotalMB = Math.round(total / 1024 / 1024);

    tray.setImage(createBarsIcon(cpuLoad, memLoad));
    tray.setToolTip(`MacMonitor  CPU: ${latestCpuPct}%  RAM: ${latestMemPct}%`);

    if (panelWindow?.isVisible()) pushStats();
  }, 1000);
});

app.on('window-all-closed', () => {
  // Keep the app running even with no windows
});
