import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skillDiff } from './diff.ts';

const recorded = JSON.parse(readFileSync(new URL('./recorded-run.json', import.meta.url), 'utf8'));

test('skillDiff isolates the sentence added to the recorded Skill 2, on word boundaries', () => {
  const [a, b] = recorded.skills as [string, string];
  const d = skillDiff(a, b);
  assert.equal(d.removed, '');
  assert.equal(d.added, 'Escalate explicit loss of processing results under exactly-once semantics to Blocker. ');
  assert.equal(d.before + d.added + d.after, b);
  assert.equal(d.before + d.removed + d.after, a);
});

test('skillDiff reports identical text as no change and a full rewrite as one replacement', () => {
  assert.deepEqual(skillDiff('same text', 'same text'), { before: 'same text', removed: '', added: '', after: '' });
  const d = skillDiff('Use Minor.', 'Use Major.');
  assert.equal(d.before, 'Use ');
  assert.equal(d.removed, 'Minor.');
  assert.equal(d.added, 'Major.');
  assert.equal(d.after, '');
});

test('sentenceDiff shows the recorded routing skills as one added sentence among unchanged ones', async () => {
  const { sentenceDiff } = await import('./diff.ts');
  const routing = JSON.parse(readFileSync(new URL('./routing-run.json', import.meta.url), 'utf8'));
  const rows = sentenceDiff(routing.skills[0], routing.skills[1]);
  assert.deepEqual(rows.map((r) => r.kind), ['same', 'same', 'same', 'same', 'added', 'same']);
  assert.match(rows[4]?.text ?? '', /^If the ticket is about Kafka Streams tasks or processing/);
  assert.deepEqual(rows.map((r) => [r.a, r.b]), [[1, 1], [2, 2], [3, 3], [4, 4], [null, 5], [5, 6]]);
});

test('sentenceDiff shows a rewritten sentence as removed then added, and keeps every sentence once', async () => {
  const { sentenceDiff } = await import('./diff.ts');
  const rows = sentenceDiff('One. Two. Three.', 'One. Deux. Three. Four.');
  assert.deepEqual(rows.map((r) => `${r.kind}:${r.text}`), ['same:One.', 'removed:Two.', 'added:Deux.', 'same:Three.', 'added:Four.']);
  assert.deepEqual(sentenceDiff('Same.', 'Same.').map((r) => r.kind), ['same']);
});
