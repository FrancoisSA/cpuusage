'use strict';
// Recalcule l'empreinte SHA-256 de prj-debloat/debloat et la réécrit dans debloat.js.
// À lancer (`npm run debloat:pin`) après toute modification volontaire du script.
const fs = require('fs');
const path = require('path');
const { sha256File } = require('../debloat');

(async () => {
  const root = path.join(__dirname, '..');
  const hash = await sha256File(path.join(root, 'prj-debloat', 'debloat'));
  const file = path.join(root, 'debloat.js');
  const src = fs.readFileSync(file, 'utf8');
  const re = /(const EXPECTED_SHA256 = ')[0-9a-f]{64}(';)/;
  if (!re.test(src)) throw new Error('[pin-debloat] EXPECTED_SHA256 introuvable dans debloat.js');
  fs.writeFileSync(file, src.replace(re, `$1${hash}$2`));
  console.log('[pin-debloat] empreinte épinglée: ' + hash);
})().catch((err) => { console.error(err.message); process.exit(1); });
