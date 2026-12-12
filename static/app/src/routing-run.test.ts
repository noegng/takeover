import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
// Trimmed copies of the private spikes/ sources, with their SHA-256: fixtures/provenance/sources.json.
const spike = (path: string) => read(`../fixtures/provenance/routing/${path}`);

interface Case { issueKey: string; cutoff: string; jira: string; input: { asOf: string; summary: string }; answers: string[]; today: { components: string[]; status: string; priority: string; summary: string }; priority: { atDecision: string; next: { at: string; to: string } | null } }
const run = read('./routing-run.json') as { labels: string[]; skills: string[]; incident: string; repeats: string; cases: Case[] };

test('routing-run.json holds exactly the 49 clean cases of the three main components', () => {
  const clean = spike('data/cases.json').cases.filter((c: { component: string }) => run.labels.includes(c.component));
  assert.equal(run.cases.length, 49);
  assert.deepEqual(run.cases.map((c) => c.issueKey), clean.map((c: { issueKey: string }) => c.issueKey));
  for (const c of run.cases) {
    const source = clean.find((s: { issueKey: string }) => s.issueKey === c.issueKey);
    assert.equal(c.jira, source.component, c.issueKey);
    assert.equal(c.cutoff, source.cutoff, c.issueKey);
    assert.equal(sha256(JSON.stringify(c.input, Object.keys(c.input).sort())), source.inputSha256, `${c.issueKey}: input differs from the spike`);
    assert.equal(c.input.asOf, c.cutoff, `${c.issueKey}: input not taken at the cutoff`);
  }
});

test('the recorded answers and skills are the 7 B run, untouched, and a second pass matched', () => {
  const source = spike('data/run-ab-7b.json');
  assert.deepEqual(run.skills, source.skills);
  for (const c of run.cases) {
    assert.deepEqual(c.answers, source.results.find((r: { issueKey: string }) => r.issueKey === c.issueKey).answers, c.issueKey);
  }
  const repeat = spike('data/run-ab-7b-repeat.json');
  assert.ok(run.cases.every((c) => JSON.stringify(c.answers) === JSON.stringify(repeat.results.find((r: { issueKey: string }) => r.issueKey === c.issueKey).answers)));
  assert.equal(run.repeats, 'A second pass gave identical answers.');
});

test('today\'s state comes from the downloaded issues, and the input never carries it', () => {
  const { issues } = spike('data/kafka-issues.json');
  for (const c of run.cases) {
    const issue = issues.find((i: { key: string }) => i.key === c.issueKey);
    assert.deepEqual(c.today.components, issue.fields.components.map((k: { name: string }) => k.name.trim()), c.issueKey);
    assert.equal(c.today.status, issue.fields.status.name);
    assert.equal(c.today.priority, issue.fields.priority.name);
    assert.deepEqual(Object.keys(c.input).sort(), ['asOf', 'issueType', 'status', 'summary'], `${c.issueKey}: input fields`);
  }
  const incident = run.cases.find((c) => c.issueKey === run.incident);
  assert.deepEqual(incident?.today.components, ['streams']);
  assert.equal(incident?.today.priority, 'Blocker');
});

test('the priority at the decision and its next change are rewound from the downloaded changelog', () => {
  const { issues } = spike('data/kafka-issues.json');
  const iso = (t: string) => new Date(t.replace(/(\d{2})(\d{2})$/, '$1:$2')).toISOString();
  for (const c of run.cases) {
    const issue = issues.find((i: { key: string }) => i.key === c.issueKey);
    const later = (issue.changelog.histories as { created: string; items: { field: string; fromString: string; toString: string }[] }[])
      .flatMap((h) => h.items.filter((i) => i.field === 'priority').map((i) => ({ at: iso(h.created), from: i.fromString, to: i.toString })))
      .filter((change) => Date.parse(change.at) > Date.parse(c.cutoff))
      .sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
    assert.equal(c.priority.atDecision, later[0]?.from ?? issue.fields.priority.name, c.issueKey);
    assert.deepEqual(c.priority.next, later[0] ? { at: later[0].at, to: later[0].to } : null, c.issueKey);
  }
  // The incident: routed at 18:06:21.346 while Major, raised to Blocker at 18:07:05.292 (REVIEW-2026-12-10.md).
  const incident = run.cases.find((c) => c.issueKey === run.incident);
  assert.deepEqual(incident?.priority, { atDecision: 'Major', next: { at: '2026-10-19T18:07:05.292Z', to: 'Blocker' } });
});
