'use strict';
// Journal de MacMonitor : stderr + fichier ~/Library/Logs/mac-monitor/macmonitor.log.
// Pourquoi un fichier : l'app est lancée par le Finder, son stderr est perdu ; sans
// journal on ne peut pas savoir pourquoi une action a échoué (cf. Total du 2026-12-04).
// Taille bornée : au-delà de MAX_BYTES le fichier devient macmonitor.log.1 (une seule
// génération conservée), donc au plus ~2 Mo sur disque.

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;
let file = null;
let queue = Promise.resolve(); // écritures sérialisées : l'ordre des lignes est garanti

/**
 * Active l'écriture dans un dossier (créé si besoin).
 * @param {string} dir dossier des journaux
 */
function init(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'macmonitor.log');
  } catch (err) {
    process.stderr.write(`[logger] Dossier de journal inutilisable (${dir}): ${err.message}\n`);
  }
}

async function append(line) {
  try {
    const st = await fs.promises.stat(file).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
    if (st && st.size > MAX_BYTES) await fs.promises.rename(file, file + '.1');
    await fs.promises.appendFile(file, line);
  } catch (err) {
    process.stderr.write(`[logger] Écriture impossible: ${err.message}\n`);
  }
}

function write(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}\n`;
  process.stderr.write(line);
  if (file) queue = queue.then(() => append(line));
}

/** Attend que toutes les lignes en file soient écrites (tests, fermeture). */
const flush = () => queue;

module.exports = {
  init, flush,
  info: (m) => write('INFO', m),
  warn: (m) => write('WARN', m),
  error: (m) => write('ERROR', m),
  path: () => file,
};
