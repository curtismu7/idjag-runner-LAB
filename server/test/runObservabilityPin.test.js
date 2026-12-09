import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPin } from '../../scripts/run-observability-checkPin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('run observability is core-only, pinned byte-for-byte, and a changed copy fails', () => {
  assert.deepEqual(checkPin(root), []);
  assert.equal(fs.existsSync(path.join(root, 'server/src/runObservabilityReaders.js')), false);
  const file = path.join(root, 'server/src/runObservability.js');
  const original = fs.readFileSync(file);
  try {
    fs.appendFileSync(file, '\n// local edit must fail\n');
    assert.deepEqual(checkPin(root), ['server/src/runObservability.js: modified (re-vendor it byte-for-byte from shared/run-observability)']);
  } finally { fs.writeFileSync(file, original); }
});
