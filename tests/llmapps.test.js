'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../llmapps');

const SAMPLE = `
 1) "Finder" ASN:0x0-0x2b02b: \n\t    bundleID="com.apple.finder"\n\t    pid = 837 type="Foreground" flavor=3
 2) "Spotify" ASN:0x0-0x3: \n\t    bundleID="com.spotify.client"\n\t    pid = 100 type="Foreground" flavor=3
 3) "oMLX" ASN:0x0-0x4: \n\t    bundleID="app.omlx"\n\t    pid = 6028 type="Foreground" flavor=3
 4) "Dock" ASN:0x0-0x5: \n\t    bundleID="com.apple.dock"\n\t    pid = 52 type="UIElement" flavor=4
 5) "Mauvais" ASN:0x0-0x6: \n\t    bundleID="x\\"; do shell script"\n\t    pid = 7 type="Foreground" flavor=3
 6) "Sans bundle" ASN:0x0-0x7: \n\t    bundleID=[ NULL ] \n\t    pid = 8 type="Foreground" flavor=3
`;

test('parseLsappinfo lit nom, bundle id, pid, type et écarte les bundle ids douteux', () => {
  const apps = m.parseLsappinfo(SAMPLE);
  assert.deepEqual(apps.map(a => a.bundleId), ['com.apple.finder', 'com.spotify.client', 'app.omlx', 'com.apple.dock']);
  assert.equal(apps[0].pid, 837);
});

test('computeCloseList ferme Spotify, garde Finder/oMLX, ignore les non-Foreground', () => {
  const { toClose, kept } = m.computeCloseList(m.parseLsappinfo(SAMPLE));
  assert.deepEqual(toClose.map(a => a.name), ['Spotify']);
  assert.deepEqual(kept.map(a => a.name).sort(), ['Finder', 'oMLX']);
});

test('liste « Garder » enregistrée : elle REMPLACE la liste par défaut (id ou nom)', () => {
  const apps = m.parseLsappinfo(SAMPLE);
  // Spotify gardé, oMLX n'est plus dans la liste → fermé ; Finder toujours gardé.
  assert.deepEqual(m.computeCloseList(apps, ['com.spotify.client']).toClose.map(a => a.name), ['oMLX']);
  assert.deepEqual(m.computeCloseList(apps, ['spotify', 'app.omlx']).toClose, []);
  assert.deepEqual(m.computeCloseList(apps, []).toClose.map(a => a.name).sort(), ['Spotify', 'oMLX']);
  // Valeur invalide ou absente → liste par défaut.
  assert.deepEqual(m.computeCloseList(apps, 'nimporte quoi').toClose.map(a => a.name), ['Spotify']);
  assert.deepEqual(m.computeCloseList(apps, null).toClose.map(a => a.name), ['Spotify']);
});

test('Finder et MacMonitor toujours gardés et verrouillés, même avec une liste vide', () => {
  const run = [
    { name: 'Finder', bundleId: 'com.apple.finder', pid: 1, type: 'Foreground' },
    { name: 'MacMonitor', bundleId: 'com.francoissalazar.macmonitor', pid: 2, type: 'UIElement', bundlePath: '/Applications/MacMonitor.app' },
  ];
  const { toClose, kept } = m.computeCloseList(run, []);
  assert.equal(toClose.length, 0);
  assert.ok(kept.every(a => a.locked));
});

test('Réglages Système n’est plus gardé par défaut', () => {
  const run = [{ name: 'Réglages Système', bundleId: 'com.apple.systempreferences', pid: 9, type: 'Foreground' }];
  assert.equal(m.computeCloseList(run).toClose.length, 1);
});

test('updateKeepList : décocher retire l’app (et son ancienne entrée par nom), cocher l’ajoute sans doublon', () => {
  const omlx = { bundleId: 'app.omlx', name: 'oMLX' };
  const fromDefault = m.updateKeepList(null, omlx, false);
  assert.ok(!fromDefault.includes('app.omlx'));
  assert.ok(fromDefault.includes('com.microsoft.VSCode'), 'part de la liste par défaut');
  assert.deepEqual(m.updateKeepList(['oMLX', 'x.y'], omlx, false), ['x.y']);
  assert.deepEqual(m.updateKeepList(['app.omlx'], omlx, true), ['app.omlx']);
});

test('VS Code et MacMonitor ne sont jamais fermés', () => {
  const run = [
    { name: 'Code', bundleId: 'com.microsoft.VSCode', pid: 1, type: 'Foreground' },
    { name: 'MacMonitor', bundleId: 'com.francoissalazar.macmonitor', pid: 2, type: 'Foreground' },
  ];
  assert.equal(m.computeCloseList(run).toClose.length, 0);
});

test('quitApp refuse un bundle id ou un pid invalide', async () => {
  for (const bad of [{ bundleId: '', pid: 5 }, { bundleId: 'a"; do shell script "id', pid: 5 }, { bundleId: 'com.x.y', pid: 1 },
                     { bundleId: 'com.x.y', pid: '12; id' }, { bundleId: 'com.x.y' }, undefined]) {
    await assert.rejects(m.quitApp(bad), /invalide/);
  }
});

test('apps tierces de la barre de menus (Insync) fermées ; helpers, système et protégées conservés', () => {
  const home = '/Users/f';
  const run = [
    { name: 'Insync', bundleId: 'com.insynchq.insync', pid: 1, type: 'UIElement', bundlePath: '/Applications/Insync.app' },
    { name: 'Tailscale', bundleId: 'io.tailscale.ipn.macos', pid: 2, type: 'UIElement', bundlePath: '/Applications/Tailscale.localized/Tailscale.app' },
    { name: 'MacMonitor', bundleId: 'com.francoissalazar.macmonitor', pid: 3, type: 'UIElement', bundlePath: '/Applications/MacMonitor.app' },
    { name: 'Claude Helper', bundleId: 'com.anthropic.claudefordesktop.helper', pid: 4, type: 'UIElement', bundlePath: '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app' },
    { name: 'Dock', bundleId: 'com.apple.dock', pid: 5, type: 'UIElement', bundlePath: '/System/Library/CoreServices/Dock.app' },
    { name: 'Perso', bundleId: 'com.perso.app', pid: 6, type: 'UIElement', bundlePath: '/Users/f/Applications/Perso.app' },
  ];
  const { toClose, kept } = m.computeCloseList(run, null, home); // null = liste par défaut
  assert.deepEqual(toClose.map(a => a.name).sort(), ['Insync', 'Perso']);
  assert.ok(kept.some(a => a.name === 'Tailscale') && kept.some(a => a.name === 'MacMonitor'));
});

test('listRunningApps lit les apps réelles (lecture seule)', { skip: process.platform !== 'darwin' }, async () => {
  const apps = await m.listRunningApps();
  assert.ok(apps.some(a => a.bundleId === 'com.apple.finder'));
});

test('navigateurs et messageries sont fermés même réduits à la barre de menus (UIElement)', () => {
  const run = [
    { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 1, type: 'UIElement' },
    { name: 'WhatsApp', bundleId: 'net.whatsapp.WhatsApp', pid: 2, type: 'UIElement' },
    { name: 'Dock', bundleId: 'com.apple.dock', pid: 3, type: 'UIElement' },
  ];
  const { toClose } = m.computeCloseList(run);
  assert.deepEqual(toClose.map(a => [a.name, a.category]), [['Google Chrome', 'navigateur'], ['WhatsApp', 'messagerie']]);
});

test('la liste de protection l’emporte sur les catégories', () => {
  const run = [{ name: 'Safari', bundleId: 'com.apple.Safari', pid: 1, type: 'Foreground' }];
  assert.equal(m.computeCloseList(run, ['com.apple.Safari']).toClose.length, 0);
});

test('isAutomationDenied reconnaît le refus TCC (-1743), pas les autres erreurs', () => {
  assert.ok(m.isAutomationDenied('execution error: Not authorized to send Apple events to Messages. (-1743)'));
  assert.ok(!m.isAutomationDenied('execution error: Messages got an error: (-128)'));
});
