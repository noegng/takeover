import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixtures = new URL('../static/app/fixtures/qwen-v11/', import.meta.url);
const run = (...args) => spawnSync(process.execPath, ['scripts/replay-qwen.mjs', ...args], { encoding: 'utf8' });

test('replay-qwen: the CLI blocks prompts B and C on SHOP-6, exactly as the public page computes', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /A→B BLOCKED 5\/5 → 4\/5 · regressions SHOP-6 · check-routing exit 1/);
  assert.match(result.stdout, /A→C BLOCKED 5\/5 → 4\/5 · regressions SHOP-6 · check-routing exit 1/);
});

test('replay-qwen fails when the recorded answers drift from the reference', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qwen-'));
  try {
    cpSync(fixtures, dir, { recursive: true });
    const healed = readFileSync(join(dir, 'active.json'), 'utf8');
    writeFileSync(join(dir, 'candidate-C.json'), healed);
    const result = run('--fixtures', dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /A→C drifted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('replay-qwen refuses unknown arguments', () => {
  const result = run('--nope');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: node scripts\/replay-qwen\.mjs/);
});
