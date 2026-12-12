import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareCase, readLabel, scoreRun } from './comparison.ts';

// Backend module without type declarations: loaded through a plain string so tsc does not resolve it.
const maskPath: string = '../../../src/mask.mjs';
const { maskForDecision } = (await import(maskPath)) as { maskForDecision: (replay: unknown) => unknown };

// Trimmed copies of the private spikes/ sources, with their SHA-256: fixtures/provenance/sources.json.
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const recorded = read('./recorded-run.json');
const LABELS = ['Minor', 'Major', 'Critical', 'Blocker'] as const;

test('readLabel accepts one allowed label, whatever the case and trailing punctuation', () => {
  assert.equal(readLabel('Minor', LABELS), 'Minor');
  assert.equal(readLabel('  blocker.\n', LABELS), 'Blocker');
  assert.equal(readLabel('Major because it is a bug', LABELS), null);
  assert.equal(readLabel('Trivial', LABELS), null);
  assert.equal(readLabel('', LABELS), null);
});

test('compareCase names what the second skill changed against the Jira decision', () => {
  assert.equal(compareCase(['Minor', 'Major'], 'Major', LABELS).kind, 'fixed');
  assert.equal(compareCase(['Major', 'Minor'], 'Major', LABELS).kind, 'regressed');
  assert.equal(compareCase(['Minor', 'Minor'], 'Minor', LABELS).kind, 'both_match');
  assert.equal(compareCase(['Minor', 'Minor'], 'Blocker', LABELS).kind, 'both_miss');
  assert.equal(compareCase(['Minor', 'Major'], 'Blocker', LABELS).kind, 'changed_still_wrong');
});

test('an unreadable answer never counts as a match', () => {
  const c = compareCase(['Minor, probably', 'Minor'], 'Minor', LABELS);
  assert.deepEqual(c.labels, [null, 'Minor']);
  assert.equal(c.kind, 'fixed');
});

test('the recorded run reads as: one fix, no regression, the targeted case still missed', () => {
  const byKey = Object.fromEntries(recorded.cases.map((c: { issueKey: string; decisions: [string, string]; jira: { after: string } }) => [c.issueKey, compareCase(c.decisions, c.jira.after, LABELS).kind]));
  assert.deepEqual(byKey, { 'KAFKA-21505': 'both_match', 'KAFKA-21298': 'both_miss', 'KAFKA-14040': 'fixed' });
  assert.deepEqual(scoreRun(recorded.cases, LABELS), { total: 3, matches: [1, 2], fixed: 1, regressed: 0 });
});

test('recorded-run.json matches the spike output, the Jira history and the masking, untouched', () => {
  const spike = read('../fixtures/provenance/local-replay/results.json');
  const samples = read('./samples.json');
  assert.deepEqual(recorded.skills, spike.skills);
  assert.deepEqual(recorded.cases.map((c: { issueKey: string; decisions: unknown }) => ({ issueKey: c.issueKey, decisions: c.decisions })), spike.results);
  for (const c of recorded.cases) {
    const sample = samples.find((s: { issueKey: string }) => s.issueKey === c.issueKey);
    assert.deepEqual(c.modelInput, maskForDecision(sample.recordedInput), `${c.issueKey}: input differs from mask.mjs`);
    assert.equal(c.jira.before, sample.recordedInput.fields.priority.name, `${c.issueKey}: priority before the change`);
    assert.equal(Date.parse(sample.cutoff), Date.parse(c.jira.at.replace(/(\d{2})(\d{2})$/, '$1:$2')) - 1, `${c.issueKey}: cutoff is 1 ms before the change`);
    const history = read(`../fixtures/provenance/apache-samples/${c.issueKey}.json`);
    const change = history.changelog.histories.flatMap((h: { created: string; items: { field: string; toString: string }[] }) => h.items.filter((i) => i.field === 'priority').map((i) => ({ at: h.created, after: i.toString })))[0];
    assert.deepEqual({ at: c.jira.at, after: c.jira.after }, change);
    assert.equal(JSON.stringify(c.modelInput).includes(c.jira.after) && c.jira.after !== c.modelInput.issueType, false, `${c.issueKey}: the decision leaks into the input`);
  }
});
