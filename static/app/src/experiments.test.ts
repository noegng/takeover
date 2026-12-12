import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { otherExperiments, summarize } from './experiments.ts';
import { classify } from './routing.ts';
import { recordedRouting as rec } from './routing-data.ts';

// Trimmed copies of the private spikes/ sources, with their SHA-256: fixtures/provenance/sources.json.
const run = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/provenance/routing-projects/runs/${name}`, import.meta.url), 'utf8')) as {
  labels: string[]; results: { issueKey: string; human: string; answers: [string, string] }[];
};

for (const e of otherExperiments) {
  test(`${e.project}: every figure of the table is recomputed from the recorded run`, () => {
    const slug = e.project === 'ReactOS' ? 'reactos-core' : 'mariadb-mdev';
    const first = run(`${slug}-ab-1.json`);
    assert.deepEqual(run(`${slug}-ab-2.json`).results, first.results, 'the second pass gave the same answers');
    const cases = first.results.map((r) => ({ issueKey: r.issueKey, jira: r.human, answers: r.answers }));
    assert.ok(cases.some((c) => c.issueKey === e.incident));
    const { project, site, incident, recordedOn, ...figures } = e;
    assert.deepEqual(summarize(classify(cases, first.labels, e.incident)), figures);
  });
}

test('Kafka: the row is the recorded board, 3 fixed (incident included) and 1 broken', () => {
  assert.deepEqual(summarize(classify(rec.cases, rec.labels, rec.incident)), { tickets: 49, matches: [37, 39], fixed: 3, broken: 1, incidentFixed: true });
});

test('a contested ticket leaves the row as it leaves the score', () => {
  const row = summarize(classify(rec.cases, rec.labels, rec.incident, new Set(['KAFKA-21244'])));
  assert.deepEqual(row, { tickets: 48, matches: [36, 39], fixed: 3, broken: 0, incidentFixed: true });
});
