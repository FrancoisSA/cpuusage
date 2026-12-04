const { app, Tray, nativeImage, shell, systemPreferences, Notification, BrowserWindow, ipcMain, powerSaveBlocker, dialog } = require('electron');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execSync, spawn, spawnSync } = require('child_process');
const zlib = require('zlib');
const debloat = require('./debloat');
const llmapps = require('./llmapps');
const levelflow = require('./levelflow');
const logger = require('./logger');
// Toutes les erreurs déjà émises par console.error (modules compris) vont aussi au journal.
console.error = (...args) => logger.error(args.map(String).join(' '));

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
      memoryPressureAlert: raw.memoryPressureAlert ?? { enabled: true },
      llmKeepApps: Array.isArray(raw.llmKeepApps) ? raw.llmKeepApps : null, // null = liste par défaut
    };
  } catch {
    return {
      intervalSeconds: 30, ramThreshold: null, cpuThreshold: null, schedules: [], cycleRules: [],
      timemachinePurge: null, timemachineAlert: null, memoryPressureAlert: { enabled: true }, llmKeepApps: null,
    };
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
      if (rule.action === 'open' && !autoLaunchBlocked()) spawn('open', ['-a', rule.app]);
      if (rule.action === 'close') spawn('pkill', ['-x', rule.app]);
    }
  }
}

// Mode LLM actif : des apps ont été fermées pour libérer la RAM. Tant qu'il dure, le
// scheduler ne doit PAS les rouvrir (ex. Insync à 08:00 ou après un seuil CPU).
// Il prend fin avec « Rouvrir » ou à la fermeture de MacMonitor.
let llmModeActive = false;
const autoLaunchBlocked = () => llmModeActive || focusState.active;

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
    if (autoLaunchBlocked()) return; // mode Focus / mode LLM : on n'auto-relance pas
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

    // Premier passage : le cycle part du lancement de MacMonitor. Avant, l'absence
    // d'historique (0) déclenchait un kill + relance de l'app à CHAQUE démarrage.
    if (!cycleLastKill.has(app)) cycleLastKill.set(app, now);
    const lastKill = cycleLastKill.get(app);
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

// ── Pression mémoire (vm_pressure) ────────────────────────────────────────────
//
// Le % de RAM utilisée est trompeur sur macOS : le système compresse et met en
// cache agressivement, un taux élevé n'indique donc pas forcément un risque.
// kern.memorystatus_vm_pressure_level reflète l'état RÉEL du gestionnaire de
// mémoire XNU : 1 normal, 2 attention (compression/swap actifs), 4 critique
// (l'OS commence à tuer des process — gel ou crash imminent si ça persiste).

const MEM_PRESSURE_LEVELS = { 1: 'normal', 2: 'warn', 4: 'critical' };
const MEM_PRESSURE_ALERT_COOLDOWN_MS = 3 * 60 * 1000; // ne pas re-notifier avant 3 min

let memPressureLevel = 'normal';
let memPressureLastNotified = 0;

/** Lit le niveau de pression mémoire XNU ; 'normal' par défaut si indisponible (non-macOS, sysctl absent) */
function readMemoryPressureLevel() {
  try {
    const raw = execSync('sysctl -n kern.memorystatus_vm_pressure_level', { timeout: 1000 }).toString().trim();
    return MEM_PRESSURE_LEVELS[Number(raw)] ?? 'normal';
  } catch (err) {
    console.error('[mempressure] Lecture impossible: ' + err.message);
    return 'normal';
  }
}

/** Notifie (avec cooldown, pour ne pas spammer) quand la pression mémoire est critique */
function runMemoryPressureAlert(cfg, level) {
  if (!cfg || cfg.enabled !== true) return;
  if (level !== 'critical') return;

  const now = Date.now();
  if (now - memPressureLastNotified < MEM_PRESSURE_ALERT_COOLDOWN_MS) return;
  memPressureLastNotified = now;

  const body = 'Le système compresse/swap agressivement et peut geler ou tuer des applications. '
             + 'Ferme des applications gourmandes ou active un profil Focus.';

  // Bip système : audible même si le centre de notifications est en Ne pas déranger
  // ou si les notifications de l'app sont désactivées côté réglages macOS.
  shell.beep();

  if (Notification.isSupported()) {
    new Notification({ title: '🔴 Pression mémoire critique', body }).show();
  } else {
    console.error('[mempressure] ' + body);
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

// ── Caféinate (empêche la mise en veille) ─────────────────────────────────────
//
// 'prevent-display-sleep' implique aussi 'prevent-app-suspension' côté Electron :
// un seul blocker suffit pour reproduire `caffeinate -di` (écran + système éveillés).

let caffeinateBlockerId = null;

function isCaffeinateActive() {
  return caffeinateBlockerId !== null && powerSaveBlocker.isStarted(caffeinateBlockerId);
}

function setCaffeinate(active) {
  if (active === isCaffeinateActive()) return;
  if (active) {
    caffeinateBlockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (caffeinateBlockerId !== null) {
    powerSaveBlocker.stop(caffeinateBlockerId);
    caffeinateBlockerId = null;
  }
  pushCaffeinateState();
  refreshTrayVisual();
}

// ── Panneau popover ───────────────────────────────────────────────────────────

let panelWindow    = null;
let panelProcsTimer = null;

// Cache mis à jour par le timer 1s de la tray — pushStats() le lit sans appeler getCpuLoad()
let latestCpuPct = 0, latestMemPct = 0;
let latestRamUsedMB = 0, latestRamFreeMB = 0, latestRamTotalMB = 0;
let latestCpuLoad = 0; // 0–1, pour redessiner l'icône tray hors du tick 1s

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

/**
 * Enregistre une clé dans schedule.json sans toucher aux autres.
 * @param {string} key
 * @param {*} value
 * @returns {Promise<void>}
 * @throws si le fichier est illisible ou non inscriptible
 */
async function saveConfigKey(key, value) {
  const p = getSchedulePath();
  try {
    const raw = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    raw[key] = value;
    await fs.promises.writeFile(p, JSON.stringify(raw, null, 2));
  } catch (err) {
    throw new Error(`[config] Sauvegarde de ${key} impossible: ${err.message}`);
  }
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
    memPressure: memPressureLevel,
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

function pushCaffeinateState() {
  if (!panelWindow?.webContents) return;
  panelWindow.webContents.send('caffeinate:state', { active: isCaffeinateActive() });
}

function pushAll() {
  pushStats();
  pushProcs();
  pushFocusState();
  pushScheduler();
  pushTmStatus();
  pushCaffeinateState();
}

// ── Handlers IPC ──────────────────────────────────────────────────────────────

// Seuls les labels de forme "com.apple.suggestd" sont acceptés pour launchctl bootout/bootstrap.
// Défense en profondeur : même si le renderer est compromis, on ne peut pas passer une
// commande arbitraire via un label malformé.
const LABEL_RE = /^[a-zA-Z0-9._-]+$/;
const isValidLabel = (l) => typeof l === 'string' && LABEL_RE.test(l);

/** Touch ID dispo sur ce Mac ET variante root installée et à jour. */
async function getTouchIdInfo() {
  const state = await debloat.getTouchIdState(os.userInfo().username);
  const available = !!(systemPreferences.canPromptTouchID && systemPreferences.canPromptTouchID());
  return { available, installed: state.installed, current: state.current };
}
async function canUseTouchId(def) {
  if (!def.touchId) return false;
  const t = await getTouchIdInfo();
  return t.available && t.installed && t.current;
}

/**
 * Dépendances réelles de levelflow.runLevel (les tests en injectent des factices).
 * La confirmation est faite ici, côté main : un renderer compromis ne peut pas la sauter.
 */
function levelDeps() {
  const user = { uid: process.getuid(), gid: process.getgid(), home: os.homedir() };
  return {
    log: logger,
    confirm: async (def, apps) => {
      const touch = await canUseTouchId(def);
      const r = await dialog.showMessageBox({
        type: 'warning', buttons: ['Annuler', 'Appliquer'], defaultId: 0, cancelId: 0,
        message: `Debloat — niveau « ${def.title} »`,
        detail: def.desc + '\n\n' + (touch ? 'Touch ID sera demandé. ' : 'Un mot de passe administrateur sera demandé. ')
              + 'Réversible avec « Restaurer » ou « Tout réactiver ».'
              + (apps.length ? `\n\nApps qui seront fermées (${apps.length}) :\n${describeApps(apps)}` : ''),
        checkboxLabel: def.danger ? 'Je comprends que iCloud, l’App Store et les mises à jour macOS cesseront de fonctionner' : undefined,
      });
      return r.response === 1 && (!def.danger || r.checkboxChecked);
    },
    canUseTouchId,
    promptTouchId: (def) => systemPreferences.promptTouchID(`appliquer le niveau « ${def.title} » de Debloat`),
    applyTouchId: (level) => debloat.applyLevelTouchId(level, os.userInfo().username),
    applyAdmin: (level) => debloat.applyLevel(getDebloatScript(), level, user),
    getStatus: () => debloat.getStatus(getDebloatScript()),
    listAppsToClose,
    closeApps: closeUselessApps,
  };
}

/** Vue de la liste dynamique : apps candidates ouvertes, triées, avec « garder » ou non. */
async function keepView() {
  const { toClose, kept } = llmapps.computeCloseList(await llmapps.listRunningApps(), loadConfig().llmKeepApps);
  const row = (keep) => (a) => ({ bundleId: a.bundleId, name: a.name, category: a.category, keep, locked: a.locked });
  const rows = [...kept.map(row(true)), ...toClose.map(row(false))]
    .sort((a, b) => Number(b.locked) - Number(a.locked) || a.name.localeCompare(b.name, 'fr'));
  return { rows, toCloseCount: toClose.length, reopenable: llmClosedApps.map(a => a.name) };
}

/** Apps à fermer (liste calculée ici, jamais fournie par le renderer). */
async function listAppsToClose() {
  return llmapps.computeCloseList(await llmapps.listRunningApps(), loadConfig().llmKeepApps).toClose;
}
const describeApps = (apps) => apps.map(a => '• ' + a.name + (a.category ? ` (${a.category})` : '')).join('\n');

/**
 * Ferme les apps (fermeture douce), mémorise celles qui se sont fermées pour « Rouvrir »
 * et bloque le relancement automatique tant que le mode LLM dure.
 * @param {object[]} toClose apps issues de computeCloseList
 * @returns {Promise<string>} résumé lisible
 */
async function closeUselessApps(toClose) {
  const { closed, stillOpen } = await llmapps.closeApps(toClose);
  const running = await llmapps.listRunningApps().catch((e) => { logger.warn('[llmapps] ' + e.message); return null; });
  logger.info(`[llmapps] fermées: ${closed.map(a => a.name).join(', ') || '—'} ; restées: ${stillOpen.map(a => a.name).join(', ') || '—'}`);
  // Démons root rattachés (isdaemon d'Insync) : arrêtés si leur app vient d'être fermée
  // OU n'est pas ouverte (le démon tourne aussi sans l'app), sauf app protégée ou restée ouverte.
  const keep = new Set(llmapps.effectiveKeepList(loadConfig().llmKeepApps));
  const stillRunning = new Set(stillOpen.map(a => a.bundleId));
  const daemonIds = Object.keys(debloat.COMPANION_DAEMONS).filter(id => !keep.has(id) && !stillRunning.has(id)
    && (closed.some(a => a.bundleId === id) || !(running ?? []).some(a => a.bundleId === id)));
  const daemons = await debloat.stopCompanionDaemons(daemonIds);
  llmStoppedDaemons = [...new Set([...llmStoppedDaemons, ...daemons.stopped])];
  const daemonNames = daemons.stopped.map(id => debloat.COMPANION_DAEMONS[id].name);
  logger.info(`[llmapps] démons arrêtés: ${daemonNames.join(', ') || '—'} ; échecs: ${daemons.failed.map(f => f.name).join(', ') || '—'}`);
  const daemonMsg = (daemonNames.length ? ` Démons arrêtés : ${daemonNames.join(', ')}.` : '')
    + daemons.failed.map(f => ` ${f.name} NON arrêté : ${f.error}.`).join('');
  llmClosedApps = [...llmClosedApps.filter(a => !closed.some(c => c.bundleId === a.bundleId)), ...closed];
  if (llmClosedApps.length > 0) llmModeActive = true;
  return `${closed.length} app(s) fermée(s)` + (stillOpen.length
    ? ` ; restées ouvertes : ${stillOpen.map(a => a.name).join(', ')} (document non enregistré ou app qui refuse de quitter).`
    : '.') + daemonMsg;
}

let llmStoppedDaemons = []; // bundle ids dont le démon root a été arrêté (relancé par Rouvrir)
let llmClosedApps = []; // apps fermées par le mode LLM, pour « Rouvrir »

/** Chemin du script debloat : dans Resources une fois packagé (asar illisible hors Electron). */
function getDebloatScript() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'debloat', 'debloat')
    : path.join(__dirname, 'prj-debloat', 'debloat');
}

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

  // Actions système déplacées de l'ancien menu clic-droit vers le panneau.
  ipcMain.handle('system:activityMonitor', () => { spawn('open', ['-a', 'Activity Monitor']); return null; });
  ipcMain.handle('system:quit',            () => { app.quit(); return null; });
  ipcMain.handle('caffeinate:toggle', () => { setCaffeinate(!isCaffeinateActive()); return { active: isCaffeinateActive() }; });
  // ── Debloat (mac-os-debloat) ────────────────────────────────────────────────
  // Le renderer n'envoie qu'une clé de niveau ; les arguments de ligne de commande
  // sont figés dans debloat.js. L'application passe par le dialogue admin macOS.
  ipcMain.handle('debloat:info', async () => {
    try {
      return { ok: true, levels: debloat.describeLevels(), status: await debloat.getStatus(getDebloatScript()),
               touchId: await getTouchIdInfo() };
    } catch (err) {
      console.error(err.message);
      return { ok: false, levels: debloat.describeLevels(), error: err.message };
    }
  });
  ipcMain.handle('debloat:touchid', async (_, { action }) => {
    if (action !== 'enable' && action !== 'disable') return { ok: false, output: 'Action inconnue' };
    try {
      const res = await debloat.setTouchIdMode(action, getDebloatScript(), os.userInfo().username);
      return { ...res, touchId: await getTouchIdInfo() };
    } catch (err) {
      console.error(err.message);
      return { ok: false, cancelled: false, output: err.message, touchId: await getTouchIdInfo() };
    }
  });
  ipcMain.handle('debloat:preview', async (_, { level }) => {
    try {
      return { ok: true, output: await debloat.previewLevel(getDebloatScript(), level) };
    } catch (err) {
      console.error(err.message);
      return { ok: false, output: err.message };
    }
  });
  ipcMain.handle('debloat:apply', async (_, { level }) => {
    const def = typeof level === 'string' && Object.hasOwn(debloat.LEVELS, level) ? debloat.LEVELS[level] : null;
    if (!def) return { ok: false, cancelled: false, output: '[debloat] Niveau inconnu' };
    try {
      return await levelflow.runLevel(level, def, levelDeps());
    } catch (err) {
      logger.error('[debloat] ' + err.message);
      return { ok: false, cancelled: false, output: err.message };
    }
  });
  // ── Mode LLM : fermer les apps inutiles (fermeture douce, jamais de kill) ─────
  // Aucun nom d'app ne vient du renderer : la liste est calculée ici puis confirmée.
  // Liste dynamique « Garder » : les apps candidates ouvertes maintenant, avec leur état.
  ipcMain.handle('llm:keepView', async () => {
    try { return { ok: true, ...(await keepView()) }; }
    catch (err) { logger.error(err.message); return { ok: false, error: err.message }; }
  });
  ipcMain.handle('llm:setKeep', async (_, { bundleId, keep } = {}) => {
    try {
      if (typeof bundleId !== 'string' || !llmapps.BUNDLE_ID_RE.test(bundleId) || typeof keep !== 'boolean') {
        throw new Error('[llmapps] Paramètres invalides');
      }
      // Seule une app affichée (donc ouverte et candidate) peut être modifiée ; Finder et
      // MacMonitor sont verrouillés.
      const row = (await keepView()).rows.find(r => r.bundleId === bundleId);
      if (!row) throw new Error('[llmapps] App inconnue ou plus ouverte');
      if (row.locked) throw new Error('[llmapps] ' + row.name + ' est toujours gardée');
      await saveConfigKey('llmKeepApps', llmapps.updateKeepList(loadConfig().llmKeepApps, row, keep));
      logger.info(`[llmapps] ${row.name} : ${keep ? 'gardée' : 'à fermer'}`);
      return { ok: true, ...(await keepView()) };
    } catch (err) { logger.error(err.message); return { ok: false, error: err.message }; }
  });
  ipcMain.handle('llm:close', async () => {
    try {
      const toClose = await listAppsToClose();
      if (toClose.length === 0) return { ok: true, message: 'Aucune app à fermer.' };
      const confirm = await dialog.showMessageBox({
        type: 'warning', buttons: ['Annuler', 'Fermer ces apps'], defaultId: 0, cancelId: 0,
        message: `Fermer ${toClose.length} app(s) pour libérer de la RAM ?`,
        detail: describeApps(toClose)
              + '\n\nFermeture douce : une app avec un document non enregistré vous le demandera et restera ouverte.',
      });
      if (confirm.response !== 1) return { ok: false, cancelled: true, message: 'Annulé' };
      return { ok: true, message: await closeUselessApps(toClose) };
    } catch (err) { console.error(err.message); return { ok: false, message: err.message }; }
  });
  ipcMain.handle('llm:reopen', async () => {
    const apps = llmClosedApps; llmClosedApps = [];
    const daemons = llmStoppedDaemons; llmStoppedDaemons = [];
    llmModeActive = false; // les règles automatiques (Insync…) reprennent
    // Démons d'abord : l'app (Insync) s'attend à trouver son démon au lancement.
    const failed = await debloat.startCompanionDaemons(daemons);
    await llmapps.reopenApps(apps);
    logger.info(`[llmapps] rouvertes: ${apps.map(a => a.name).join(', ') || '—'} ; démons non relancés: ${failed.join(', ') || '—'}`);
    return { ok: failed.length === 0, message: `${apps.length} app(s) rouverte(s).`
      + (failed.length ? ` Démons NON relancés : ${failed.join(', ')} (ils reviendront au redémarrage du Mac).` : '') };
  });
  ipcMain.handle('tm:purge', () => {
    const { timemachinePurge } = loadConfig();
    purgeTimemachineSnapshots(
      timemachinePurge?.reclaimBytes ?? 100000000000,
      timemachinePurge?.urgency ?? 4
    );
    return null;
  });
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
    runMemoryPressureAlert(fresh.memoryPressureAlert, memPressureLevel);
  }, interval);

  // Tick immédiat
  runTimeScheduler(cfg.schedules);
  runTimemachineAlert(cfg.timemachineAlert); // renseigne le cache dès le démarrage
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

// Pression → hauteur/couleur de la barre RAM de l'icône (mêmes paliers que la jauge du panneau) :
// un % de RAM utilisée élevé n'indique pas forcément un risque sur macOS (compression agressive),
// alors que kern.memorystatus_vm_pressure_level reflète l'état réel du gestionnaire mémoire.
const PRESSURE_FILL  = { normal: 0.33, warn: 0.66, critical: 1 };
const PRESSURE_COLOR = { normal: '#00CC44', warn: '#FF8800', critical: '#FF2222' };

function createBarsIcon(cpuLoad, memPressure = 'normal', caffeinate = false) {
  const size = 22;
  const barH = 16; // inner fill height (y 3–18)
  const cpuFill = Math.round(cpuLoad * barH);
  const memFill = Math.round((PRESSURE_FILL[memPressure] ?? PRESSURE_FILL.normal) * barH);
  const [cr, cg, cb] = colorToRgb(getColor(cpuLoad));
  const [mr, mg, mb] = colorToRgb(PRESSURE_COLOR[memPressure] ?? PRESSURE_COLOR.normal);
  const border = [160, 160, 160, 200];
  const bg     = [60, 60, 60, 80];
  const empty  = [0, 0, 0, 0];
  const caffeineDot = [255, 214, 10, 255]; // --warn, seule couleur distincte du dégradé CPU/RAM

  // CPU bar:  x 3–9,  RAM bar (pression): x 12–18,  both y 2–19
  // Pastille caféinate : coin haut-droit, hors des barres, visible seulement si active.
  const buf = createPNG(size, (x, y) => {
    const inCpu = x >= 3  && x <= 9  && y >= 2 && y <= 19;
    const inMem = x >= 12 && x <= 18 && y >= 2 && y <= 19;
    const inCaffeineDot = caffeinate && x >= 19 && x <= 21 && y >= 0 && y <= 2;

    if (inCpu) {
      if (x === 3 || x === 9 || y === 2 || y === 19) return border;
      return y >= (19 - cpuFill) ? [cr, cg, cb, 255] : bg;
    }
    if (inMem) {
      if (x === 12 || x === 18 || y === 2 || y === 19) return border;
      return y >= (19 - memFill) ? [mr, mg, mb, 255] : bg;
    }
    if (inCaffeineDot) return caffeineDot;
    return empty;
  });
  return nativeImage.createFromBuffer(buf);
}

/** Redessine l'icône tray immédiatement (hors tick 1s), ex. juste après un toggle caféinate */
function refreshTrayVisual() {
  if (!tray) return;
  tray.setImage(createBarsIcon(latestCpuLoad, memPressureLevel, isCaffeinateActive()));
  tray.setToolTip(
    `MacMonitor  CPU: ${latestCpuPct}%  RAM: ${latestMemPct}%`
    + (isCaffeinateActive() ? '  ☕ éveillé' : '')
    + (memPressureLevel === 'critical' ? '  🔴 mémoire critique' : '')
  );
}

app.whenReady().then(() => {
  logger.init(app.getPath('logs')); // ~/Library/Logs/mac-monitor/macmonitor.log
  logger.info('[main] MacMonitor ' + app.getVersion() + ' démarré');
  ensureScheduleFile();

  // Hide from the Dock — this is a pure menubar app
  if (app.dock) app.dock.hide();

  // Launch at login
  app.setLoginItemSettings({ openAtLogin: true });

  // Establish a baseline CPU reading
  getCpuLoad();

  tray = new Tray(createBarsIcon(0, 'normal'));
  tray.setToolTip('MacMonitor — chargement…');

  // Caféinate activé par défaut au lancement de l'app.
  setCaffeinate(true);

  // Panneau unique : n'importe quel clic (gauche ou droit) ouvre/ferme le popover.
  // Toutes les fonctions de l'app vivent désormais dans ce panneau.
  tray.on('click',       () => togglePanel());
  tray.on('right-click', () => togglePanel());

  // Panneau, IPC, carte des LaunchAgents
  setupIpcHandlers();
  createPanelWindow();
  buildLaunchAgentMap();
  refreshGuiAppPids();
  setInterval(refreshGuiAppPids, 5000);

  // Scheduler
  startScheduler();

  // Mise à jour icône, tooltip et cache stats — source unique de getCpuLoad()
  let tickCount = 0;
  setInterval(() => {
    tickCount++;
    const cpuLoad = getCpuLoad();
    const total   = os.totalmem();
    const free    = os.freemem();
    const memLoad = 1 - free / total;

    latestCpuPct    = Math.round(cpuLoad * 100);
    latestMemPct    = Math.round(memLoad * 100);
    latestRamUsedMB = Math.round((total - free) / 1024 / 1024);
    latestRamFreeMB = Math.round(free / 1024 / 1024);
    latestRamTotalMB = Math.round(total / 1024 / 1024);
    latestCpuLoad   = cpuLoad;

    // Un tick sur deux (~2s) : sysctl est bon marché mais inutile de le spawn chaque seconde.
    if (tickCount % 2 === 0) memPressureLevel = readMemoryPressureLevel();

    refreshTrayVisual();

    if (panelWindow?.isVisible()) pushStats();
  }, 1000);
});

app.on('before-quit', () => {
  // Arrêt explicite : macOS libère l'assertion à la mort du process de toute façon,
  // mais on ne veut pas dépendre de ce comportement implicite.
  if (caffeinateBlockerId !== null) {
    powerSaveBlocker.stop(caffeinateBlockerId);
    caffeinateBlockerId = null;
  }
  // Mode LLM en cours : on relance les démons arrêtés (isdaemon), sinon la synchro
  // resterait coupée jusqu'au redémarrage du Mac. Synchrone : before-quit n'attend pas.
  for (const [cmd, args] of debloat.companionStartCommands(llmStoppedDaemons)) {
    const r = spawnSync(cmd, args, { timeout: 5000 });
    if (r.status !== 0) logger.error(`[main] Relance démon à la fermeture: ${String(r.stderr || r.error?.message || '').trim()}`);
  }
  llmStoppedDaemons = [];
});

app.on('window-all-closed', () => {
  // Keep the app running even with no windows
});
