'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const d = require('../debloat');

const SCRIPT = path.join(__dirname, '..', 'prj-debloat', 'debloat');
const CTX = { script: '/Applications/Mac Monitor.app/debloat', uid: 501, gid: 20, home: '/Users/jean d\'arc' };

test('shQuote protège les apostrophes', () => {
  assert.equal(d.shQuote("a'b"), `'a'\\''b'`);
});

test('asEscape protège guillemets et antislashs', () => {
  assert.equal(d.asEscape('a"b\\c'), 'a\\"b\\\\c');
});

test('aucun niveau n’expose --disable-sip / --enable-sip', () => {
  for (const l of Object.values(d.LEVELS)) {
    assert.ok(!l.args.some(a => /sip/i.test(a)), 'argument SIP interdit');
  }
});

test('buildApplyCommand refuse un niveau inconnu ou injecté', () => {
  for (const bad of ['nope', "telemetry'; rm -rf ~; '", '__proto__', 'constructor', undefined, 42]) {
    assert.throws(() => d.buildApplyCommand(bad, CTX), /Niveau inconnu/);
  }
});

test('buildApplyCommand refuse uid root ou non entier', () => {
  assert.throws(() => d.buildApplyCommand('telemetry', { ...CTX, uid: 0 }), /uid\/gid/);
  assert.throws(() => d.buildApplyCommand('telemetry', { ...CTX, uid: '501; id' }), /uid\/gid/);
});

test('buildApplyCommand : arguments figés, chemins quotés, UID transmis', () => {
  const c = d.buildApplyCommand('balanced', CTX);
  assert.match(c, /DEBLOAT_UID=501 /);
  assert.match(c, /\/usr\/bin\/python3 -I '\/Applications\/Mac Monitor\.app\/debloat' '--preset' 'balanced'/);
  assert.match(c, /chown -R 501:20 '\/Users\/jean d'\\''arc\/\.mac-os-debloat'/);
  assert.ok(!c.includes('--dry-run'));
});

test('buildAppleScript échappe la commande', () => {
  const s = d.buildAppleScript('echo "x"');
  assert.equal(s, 'do shell script "echo \\"x\\"" with administrator privileges');
});

test('l’empreinte épinglée correspond au script embarqué', async () => {
  assert.equal(await d.sha256File(SCRIPT), d.EXPECTED_SHA256);
});

test('assertScriptIntegrity refuse un script modifié', async () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dbl-')), 'debloat');
  fs.writeFileSync(tmp, '#!/usr/bin/env python3\nprint("autre chose")\n');
  await assert.rejects(d.assertScriptIntegrity(tmp), /Empreinte/);
  await assert.doesNotReject(d.assertScriptIntegrity(SCRIPT));
});

test('previewLevel refuse restore (pas de --dry-run)', async () => {
  await assert.rejects(d.previewLevel(SCRIPT, 'restore'), /Aperçu indisponible/);
});

test('getStatus lit l’état réel (lecture seule)', { skip: process.platform !== 'darwin' }, async () => {
  const st = await d.getStatus(SCRIPT);
  assert.ok(st.labelsPresent > 0);
  assert.equal(typeof st.sipEnabled, 'boolean');
});

test('sudoers : 5 commandes debloat exactes, sans joker, sans SIP', () => {
  const lines = d.buildSudoersLines('francois').filter(l => !l.startsWith('#') && l.includes('python3'));
  assert.equal(lines.length, 5);
  for (const l of lines) {
    assert.match(l, /^francois ALL=\(root\) NOPASSWD: \/usr\/bin\/python3 -I \/Library\/PrivilegedHelperTools\/macmonitor-debloat --[a-z-]+( [a-z]+)?$/);
    assert.ok(!l.includes('*') && !/sip/i.test(l));
  }
});

test('sudoers : nom d’utilisateur invalide refusé', () => {
  for (const bad of ['', 'a b', 'x\nroot ALL=(ALL) NOPASSWD: ALL', undefined]) {
    assert.throws(() => d.buildSudoersLines(bad), /utilisateur invalide/);
  }
});

test('commande d’installation : copie root, empreinte de la copie, visudo avant mise en place', () => {
  const c = d.buildInstallCommand({ script: '/x/debloat', username: 'francois' });
  assert.match(c, /^set -e; \/usr\/bin\/install -m 755 -o root -g wheel '\/x\/debloat' /);
  assert.ok(c.includes(d.EXPECTED_SHA256));
  assert.ok(c.indexOf('visudo -cf') < c.indexOf('/bin/mv'));
});

test('applyLevelTouchId refuse les niveaux inconnus', () => {
  assert.throws(() => d.applyLevelTouchId('nope', 'francois'), /non disponible avec Touch ID/);
});

test('le repère de règles change si les règles ou l’utilisateur changent ; installation et désinstallation le gèrent', () => {
  const c = d.buildInstallCommand({ script: '/x/debloat', username: 'francois' });
  assert.match(c, /macmonitor-debloat\.rules/);
  assert.ok(c.indexOf('/bin/mv') < c.indexOf('printf \'%s\' '), 'repère écrit après la mise en place de la règle');
  assert.match(d.buildUninstallCommand(), /macmonitor-debloat\.rules/);
});

test('sudoers : démon Insync, uniquement bootout/bootstrap exacts sur son label et son plist', () => {
  const lines = d.buildSudoersLines('francois').filter(l => l.includes('launchctl'));
  assert.deepEqual(lines, [
    'francois ALL=(root) NOPASSWD: /bin/launchctl bootout system/com.insynchq.insync.daemon',
    'francois ALL=(root) NOPASSWD: /bin/launchctl bootstrap system /Library/LaunchDaemons/com.insynchq.insync.daemon.plist',
  ]);
});

test('démons : une app sans démon rattaché ne déclenche rien', async () => {
  assert.deepEqual(await d.stopCompanionDaemons(['com.apple.Safari', 'x.y']), { stopped: [], failed: [] });
  assert.deepEqual(await d.startCompanionDaemons(['com.apple.Safari']), []);
  assert.deepEqual(d.companionStartCommands(['com.apple.Safari', 'com.insynchq.insync']),
    [['/usr/bin/sudo', ['-n', '/bin/launchctl', 'bootstrap', 'system', '/Library/LaunchDaemons/com.insynchq.insync.daemon.plist']]]);
});
