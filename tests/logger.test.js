'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../logger');

test('logger écrit des lignes horodatées avec niveau, dans l’ordre', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmlog-'));
  logger.init(dir);
  logger.info('[t] un'); logger.error('[t] deux');
  await logger.flush();
  const lines = fs.readFileSync(path.join(dir, 'macmonitor.log'), 'utf8').trim().split('\n');
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z \[INFO\] \[t\] un$/);
  assert.match(lines[1], /\[ERROR\] \[t\] deux$/);
});
