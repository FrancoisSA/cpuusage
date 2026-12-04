'use strict';
// Test d'intégration DANS Electron (même environnement que l'app packagée) :
// ouvre la Calculette, vérifie qu'elle est candidate, la ferme par llmapps, vérifie
// qu'elle est fermée. Ne touche à aucune autre app.
// Lancer : npx electron tests/e2e/llmapps.electron.js
const { app } = require('electron');
const { execFileSync } = require('child_process');
const m = require('../../llmapps');

const ID = 'com.apple.calculator';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
  let code = 1;
  try {
    execFileSync('/usr/bin/open', ['-g', '-b', ID]);
    await sleep(2500);
    const running = await m.listRunningApps();
    const calc = running.find(a => a.bundleId === ID);
    if (!calc) throw new Error('Calculette introuvable dans lsappinfo');
    const { toClose } = m.computeCloseList(running);
    if (!toClose.some(a => a.bundleId === ID)) throw new Error('Calculette absente de la liste à fermer');
    console.log(`liste à fermer vue depuis Electron (${toClose.length}) : ${toClose.map(a => a.name).join(', ')}`);
    const r = await m.quitApp(calc);
    console.log('quitApp ->', JSON.stringify(r));
    await sleep(2000);
    if (await m.isRunning(ID)) throw new Error('Calculette toujours ouverte après quitApp');
    console.log('OK : Calculette fermée depuis Electron');
    code = 0;
  } catch (err) {
    console.error('ECHEC : ' + err.message);
  }
  app.exit(code);
});
