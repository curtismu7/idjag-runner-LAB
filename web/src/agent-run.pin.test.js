// This lab's agent-run copy is independent of the canonical source. Verify every file
// against the copied canonical pin instead of passing CI through the source-tree test skip.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.cwd(), 'src', 'agent-run');
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('vendored agent-run', () => {
  it('matches every hash in the copied canonical agent-run.sha256', () => {
    const lines = fs.readFileSync(path.join(dir, 'agent-run.sha256'), 'utf8').split('\n');
    const pins = lines.map((line) => /^([0-9a-f]{64})  (.+)$/.exec(line)).filter(Boolean);
    expect(pins.length).toBe(63);
    for (const [, hash, file] of pins) expect(sha(path.join(dir, file)), file).toBe(hash);
  });
});
