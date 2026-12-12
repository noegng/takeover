import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, compareWithRecorded, replayAll, verdict, type RoutedCase } from './routing.ts';
import { recordedRouting } from './routing-data.ts';

const LABELS = ['streams', 'clients', 'group-coordinator'] as const;
const routed = (issueKey: string, jira: string, a: string, b: string): RoutedCase => ({ issueKey, jira, answers: [a, b] });
const C1 = '2026-10-19T18:06:21.345Z';
const C2 = '2026-10-20T08:00:00.000Z';
const input = (asOf: string) => ({ asOf, summary: 'A title', issueType: 'Bug', status: 'Open' });

test('the recorded 7 B run reads: incident fixed, 2 other fixes, 1 regression, 45 unchanged, 37 then 39 of 49', () => {
  const r = classify(recordedRouting.cases, LABELS, recordedRouting.incident);
  assert.equal(r.incident?.issueKey, 'KAFKA-21298');
  assert.equal(r.incident?.kind, 'fixed');
  assert.deepEqual(r.moves.filter((m) => m.group === 'fixed').map((m) => m.issueKey), ['KAFKA-21297', 'KAFKA-21140']);
  assert.deepEqual(r.moves.filter((m) => m.group === 'regressed').map((m) => m.issueKey), ['KAFKA-21244']);
  assert.deepEqual(r.counts, { moved: 4, unchanged: 45, unchangedMatch: 36, unchangedMiss: 9, unreadable: 0 });
  assert.deepEqual(r.score, { total: 49, matches: [37, 39] });
  const reg = r.moves.find((m) => m.issueKey === 'KAFKA-21244');
  assert.deepEqual({ from: reg?.from, to: reg?.to, jira: reg?.jira }, { from: 'group-coordinator', to: 'clients', jira: 'group-coordinator' });
});

test('moves are ordered incident, regressions, fixes, other changes, then unchanged', () => {
  const r = classify([
    routed('K-1', 'streams', 'streams', 'streams'),
    routed('K-2', 'streams', 'clients', 'streams'),
    routed('K-3', 'clients', 'clients', 'streams'),
    routed('K-4', 'clients', 'streams', 'group-coordinator'),
    routed('K-5', 'streams', 'clients', 'streams'),
  ], LABELS, 'K-5');
  assert.deepEqual(r.moves.map((m) => [m.issueKey, m.group]), [['K-5', 'incident'], ['K-3', 'regressed'], ['K-2', 'fixed'], ['K-4', 'changed_still_wrong'], ['K-1', 'unchanged']]);
});

test('the verdict and the score line are derived from the run', () => {
  const v = verdict(classify(recordedRouting.cases, LABELS, recordedRouting.incident));
  assert.deepEqual(v.headline, ['The line fixes KAFKA-21298.', 'It also sends KAFKA-21244 away from the team Jira chose.']);
  assert.equal(v.score, 'Skill A matched Jira on 37 of 49 tickets, Skill B on 39. 4 decisions moved, 45 did not.');
});

test('the verdict covers a missed incident, several regressions and none', () => {
  const many = verdict(classify([routed('K-1', 'streams', 'clients', 'clients'), routed('K-2', 'clients', 'clients', 'streams'), routed('K-3', 'clients', 'clients', 'streams')], LABELS, 'K-1'));
  assert.deepEqual(many.headline, ['The line still misses K-1.', 'It also sends 2 other tickets away from the team Jira chose.']);
  const none = verdict(classify([routed('K-1', 'streams', 'clients', 'streams')], LABELS, 'K-1'));
  assert.deepEqual(none.headline, ['The line fixes K-1.', 'No other ticket moved away from the team Jira chose.']);
  const already = verdict(classify([routed('K-1', 'streams', 'streams', 'streams')], LABELS, 'K-1'));
  assert.equal(already.headline[0], 'K-1 already went to the team Jira chose, before and after the line.');
  const broke = verdict(classify([routed('K-1', 'streams', 'streams', 'clients')], LABELS, 'K-1'));
  assert.equal(broke.headline[0], 'The line breaks K-1, which already went to the team Jira chose.');
  const singular = verdict(classify([routed('K-1', 'streams', 'streams', 'streams')], LABELS, 'K-1'));
  assert.equal(singular.score, 'Skill A matched Jira on 1 of 1 ticket, Skill B on 1. No decision moved.');
});

test('a contested Jira choice is set aside from the score and the verdict, never deleted', () => {
  const r = classify(recordedRouting.cases, LABELS, recordedRouting.incident, new Set(['KAFKA-21244']));
  assert.deepEqual(r.score, { total: 48, matches: [36, 39] });
  assert.equal(r.moves.find((m) => m.issueKey === 'KAFKA-21244')?.contested, true);
  assert.equal(r.moves.length, 49);
  const v = verdict(r);
  assert.equal(v.headline[1], 'No other ticket moved away from the team Jira chose.');
  assert.equal(v.score, 'Skill A matched Jira on 36 of 48 tickets, Skill B on 39. 4 decisions moved, 45 did not. 1 contested ticket set aside.');
});

test('a contested incident is not judged: the verdict says so instead of claiming a fix', () => {
  const r = classify(recordedRouting.cases, LABELS, recordedRouting.incident, new Set(['KAFKA-21298']));
  assert.deepEqual(r.score, { total: 48, matches: [37, 38] });
  const v = verdict(r);
  assert.equal(v.headline[0], 'Incident reference contested: KAFKA-21298 is set aside, so the line is not judged on it.');
  assert.ok(!v.headline.some((line) => /fixes KAFKA-21298/.test(line)));
  assert.equal(v.setAside, 'Set aside from the score: KAFKA-21298 (the incident).');
});

test('a contested secondary ticket leaves the incident line alone and is named next to the verdict', () => {
  const v = verdict(classify(recordedRouting.cases, LABELS, recordedRouting.incident, new Set(['KAFKA-21244', 'KAFKA-21140'])));
  assert.equal(v.headline[0], 'The line fixes KAFKA-21298.');
  assert.equal(v.setAside, 'Set aside from the score: KAFKA-21140, KAFKA-21244.');
  assert.equal(verdict(classify(recordedRouting.cases, LABELS, recordedRouting.incident)).setAside, null);
});

test('an unreadable answer is its own group, never counted as an unchanged decision', () => {
  const r = classify([routed('K-1', 'streams', 'clients', 'streams'), routed('K-2', 'streams', 'no idea', 'not sure'), routed('K-3', 'clients', 'clients', 'clients')], LABELS, 'K-1');
  assert.equal(r.moves.find((m) => m.issueKey === 'K-2')?.group, 'unreadable');
  assert.deepEqual(r.counts, { moved: 1, unchanged: 1, unchangedMatch: 1, unchangedMiss: 0, unreadable: 1 });
  assert.equal(verdict(r).score, 'Skill A matched Jira on 1 of 3 tickets, Skill B on 2. 1 decision moved, 1 did not. 1 ticket with an answer that is not one team.');
});

test('an answer that is not exactly one label never counts as a match', () => {
  const r = classify([routed('K-1', 'streams', 'streams', 'It is streams')], LABELS, 'K-1');
  assert.equal(r.moves[0]?.to, null);
  assert.equal(r.moves[0]?.kind, 'regressed');
  assert.deepEqual(r.score.matches, [1, 0]);
});

test('compareWithRecorded tells, per skill, whether the text was edited and how many answers repeat', () => {
  const recorded = { skills: ['A', 'B'] as [string, string], cases: [routed('K-1', 'streams', 'streams', 'clients'), routed('K-2', 'streams', 'clients', 'streams')] };
  const now = [routed('K-1', 'streams', ' streams\n', 'streams'), routed('K-2', 'streams', 'streams', 'streams')];
  assert.deepEqual(compareWithRecorded(now, ['A', 'B'], recorded), [
    'Skill A: same text as recorded, same answer on 1 of 2 tickets.',
    'Skill B: same text as recorded, same answer on 1 of 2 tickets.',
  ]);
  assert.deepEqual(compareWithRecorded(now, ['A', 'B edited'], recorded)[1], 'Skill B: text edited, so there is no recorded answer to compare.');
});

test('replayAll runs every ticket in order, reports progress and returns the answers', async () => {
  const seen: string[] = [];
  const progress: number[] = [];
  const out = await replayAll([{ issueKey: 'K-1', cutoff: C1 }, { issueKey: 'K-2', cutoff: C2 }], ['s1', 's2'], async (req) => {
    seen.push(`${req.issueKey}@${req.cutoff}:${req.skills.join('|')}`);
    return { ok: true, result: { input: input(req.cutoff), decisions: [`${req.issueKey}-a`, `${req.issueKey}-b`] } };
  }, { isCurrent: () => true, onProgress: (done) => progress.push(done) });
  assert.deepEqual(seen, [`K-1@${C1}:s1|s2`, `K-2@${C2}:s1|s2`]);
  assert.deepEqual(progress, [1, 2]);
  assert.deepEqual(out, { status: 'done', answers: { 'K-1': ['K-1-a', 'K-1-b'], 'K-2': ['K-2-a', 'K-2-b'] } });
});

test('replayAll stops at the first failure, and drops everything once the run is no longer current', async () => {
  let calls = 0;
  const failing = await replayAll([{ issueKey: 'K-1', cutoff: 'c' }, { issueKey: 'K-2', cutoff: 'c' }], ['a', 'b'], async () => {
    calls += 1;
    return { ok: false, message: 'boom' };
  }, { isCurrent: () => true, onProgress: () => {} });
  assert.deepEqual(failing, { status: 'failed', issueKey: 'K-1', done: 0, message: 'boom' });
  assert.equal(calls, 1);

  let current = true;
  const stale = await replayAll([{ issueKey: 'K-1', cutoff: 'c' }, { issueKey: 'K-2', cutoff: 'c' }], ['a', 'b'], async () => {
    current = false;
    return { ok: true, result: { input: input(C1), decisions: ['x', 'y'] } };
  }, { isCurrent: () => current, onProgress: () => assert.fail('no progress once stale') });
  assert.deepEqual(stale, { status: 'stale' });
});

test('replayAll refuses an answer computed on another instant than the one requested', async () => {
  const out = await replayAll([{ issueKey: 'K-1', cutoff: C1 }], ['a', 'b'], async () => ({ ok: true, result: { input: input(C2), decisions: ['x', 'y'] } }),
    { isCurrent: () => true, onProgress: () => assert.fail('no progress for a mismatched input') });
  assert.equal(out.status, 'failed');
  assert.match(out.status === 'failed' ? out.message : '', /another instant/);
});
