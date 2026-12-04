'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runLevel } = require('../levelflow');

const TOTAL = { title: 'Total', closesApps: true, danger: true };
const TELEMETRY = { title: 'Télémétrie' };
const APPS = [{ name: 'Safari' }, { name: 'Aperçu' }, { name: 'Insync' }];

/** Dépendances factices ; `calls` trace l'ordre des étapes. */
function fakeDeps(over = {}) {
  const calls = [];
  const deps = {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    confirm: async (def, apps) => { calls.push(['confirm', apps.length]); return true; },
    canUseTouchId: async () => true,
    promptTouchId: async () => { calls.push(['touchid']); },
    applyTouchId: async () => { calls.push(['sudo']); return { ok: true, output: 'nothing to change — already in the requested state' }; },
    applyAdmin: async () => { calls.push(['admin']); return { ok: true, output: 'applied' }; },
    getStatus: async () => ({ disabled: 155 }),
    listAppsToClose: async () => APPS,
    closeApps: async (apps) => { calls.push(['close', apps.map(a => a.name)]); return `${apps.length} app(s) fermée(s).`; },
    ...over,
  };
  return { deps, calls };
}

test('Total : ferme les apps même quand debloat n’a « rien à changer » (bug du 2026-12-04)', async () => {
  const { deps, calls } = fakeDeps();
  const r = await runLevel('all', TOTAL, deps);
  assert.deepEqual(calls.map(c => c[0]), ['confirm', 'touchid', 'sudo', 'close']);
  assert.deepEqual(calls.at(-1)[1], ['Safari', 'Aperçu', 'Insync']);
  assert.match(r.output, /nothing to change[\s\S]*Apps : 3 app\(s\) fermée\(s\)/);
});

test('Total : la confirmation reçoit la liste des apps', async () => {
  const { deps, calls } = fakeDeps();
  await runLevel('all', TOTAL, deps);
  assert.deepEqual(calls[0], ['confirm', 3]);
});

test('Total : ferme aussi les apps si debloat échoue (sans annulation)', async () => {
  const { deps, calls } = fakeDeps({ applyTouchId: async () => ({ ok: false, output: 'sudo: erreur' }) });
  const r = await runLevel('all', TOTAL, deps);
  assert.ok(calls.some(c => c[0] === 'close'));
  assert.equal(r.ok, false);
});

test('Total : ferme aussi les apps si debloat LÈVE une exception', async () => {
  const { deps, calls } = fakeDeps({ applyTouchId: async () => { throw new Error('boum'); } });
  const r = await runLevel('all', TOTAL, deps);
  assert.ok(calls.some(c => c[0] === 'close'));
  assert.match(r.output, /boum/);
});

test('annulation à la confirmation : rien n’est appliqué ni fermé', async () => {
  const { deps, calls } = fakeDeps({ confirm: async () => false });
  const r = await runLevel('all', TOTAL, deps);
  assert.equal(r.cancelled, true);
  assert.deepEqual(calls, []);
});

test('Touch ID refusé : ni debloat, ni mot de passe, ni fermeture', async () => {
  const { deps, calls } = fakeDeps({ promptTouchId: async () => { throw new Error('refus'); } });
  const r = await runLevel('all', TOTAL, deps);
  assert.equal(r.cancelled, true);
  assert.deepEqual(calls.map(c => c[0]), ['confirm']);
});

test('règle sudoers absente : repli sur le dialogue admin, puis fermeture', async () => {
  const { deps, calls } = fakeDeps({ applyTouchId: async () => ({ ok: false, needsSetup: true, output: '' }) });
  await runLevel('all', TOTAL, deps);
  assert.deepEqual(calls.map(c => c[0]), ['confirm', 'touchid', 'admin', 'close']);
});

test('dialogue admin annulé : pas de fermeture', async () => {
  const { deps, calls } = fakeDeps({ canUseTouchId: async () => false,
    applyAdmin: async () => ({ ok: false, cancelled: true, output: 'Annulé' }) });
  const r = await runLevel('all', TOTAL, deps);
  assert.equal(r.cancelled, true);
  assert.ok(!calls.some(c => c[0] === 'close'));
});

test('liste des apps en échec : l’erreur est AFFICHÉE, pas « 0 app » en silence', async () => {
  const { deps, calls } = fakeDeps({ listAppsToClose: async () => { throw new Error('lsappinfo introuvable'); } });
  const r = await runLevel('all', TOTAL, deps);
  assert.match(r.output, /ERREUR, liste des apps impossible : lsappinfo introuvable/);
  assert.ok(!calls.some(c => c[0] === 'close'));
});

test('fermeture en échec : l’erreur est affichée', async () => {
  const { deps } = fakeDeps({ closeApps: async () => { throw new Error('osascript absent'); } });
  const r = await runLevel('all', TOTAL, deps);
  assert.match(r.output, /ERREUR à la fermeture : osascript absent/);
});

test('niveau sans fermeture (Télémétrie) : aucune app touchée', async () => {
  const { deps, calls } = fakeDeps();
  await runLevel('telemetry', TELEMETRY, deps);
  assert.ok(!calls.some(c => c[0] === 'close'));
  assert.deepEqual(calls[0], ['confirm', 0]);
});

test('Total sans app ouverte : l’étape de fermeture tourne quand même (arrêt des démons comme isdaemon)', async () => {
  const { deps, calls } = fakeDeps({ listAppsToClose: async () => [] });
  await runLevel('all', TOTAL, deps);
  assert.deepEqual(calls.at(-1), ['close', []]);
});
