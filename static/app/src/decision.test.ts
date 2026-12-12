import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { correct, decide, evaluate, forget, initialState, previousDecision, recordedVersion, restoreState } from './decision.ts';
import { recordedRouting } from './routing-data.ts';
import type { AgentState, Correction, Version } from './takeover-types.ts';

// Trimmed copies of the private spikes/ sources, with their SHA-256: fixtures/provenance/sources.json.
const spike = (path: string) => JSON.parse(readFileSync(new URL(`../fixtures/provenance/routing/${path}`, import.meta.url), 'utf8'));
const keys = recordedRouting.cases.map((c) => c.issueKey);
const protect: Correction = { issueKey: 'KAFKA-21244', team: 'group-coordinator', reason: 'Broker-side configuration' };
const incident: Correction = { issueKey: 'KAFKA-21298', team: 'streams', reason: 'Streams task recreation' };
const AT = '2026-12-11T10:00:00.000Z';
const local = (answers: Record<string, string>, skill = 'Edited instructions'): Version => ({ id: 'local-1', skill, source: 'local', answers });

test('recorded A and B are the 7 B run in routing-run.json, C the one-line rewrite in run-ac-7b.json', () => {
  const ab = spike('data/run-ab-7b.json');
  const ac = spike('data/run-ac-7b.json');
  const answersOf = (results: { issueKey: string; answers: string[] }[], column: number) =>
    Object.fromEntries(keys.map((k) => [k, results.find((r) => r.issueKey === k)!.answers[column]]));
  assert.deepEqual(recordedVersion('A'), { id: 'A', skill: ab.skills[0], source: 'recorded', answers: answersOf(ab.results, 0) });
  assert.deepEqual(recordedVersion('B'), { id: 'B', skill: ab.skills[1], source: 'recorded', answers: answersOf(ab.results, 1) });
  assert.deepEqual(recordedVersion('C'), { id: 'C', skill: spike('skill-ac.json').skills[1], source: 'recorded', answers: answersOf(ac.results, 1) });
  // run-ac-7b.json replayed B as its first skill: it reproduced the recorded B, so C is compared on the same footing.
  assert.equal(ac.skills[0], ab.skills[1]);
  assert.deepEqual(answersOf(ac.results, 0), recordedVersion('B').answers);
});

test('initial state: A active, no correction, no history', () => {
  assert.deepEqual(initialState(), { active: recordedVersion('A'), corrections: [], history: [] });
});

test('B against A on the 49 Jira decisions: 37 → 39, the incident and 2 others gained, KAFKA-21244 lost', () => {
  const r = evaluate(initialState(), recordedVersion('B'));
  assert.deepEqual([r.before, r.after, r.total], [37, 39, 49]);
  assert.deepEqual([...r.gained].sort(), ['KAFKA-21140', 'KAFKA-21297', 'KAFKA-21298']);
  assert.deepEqual(r.lost, ['KAFKA-21244']);
  assert.equal(r.changed.length, 4);
  assert.deepEqual(r.conflicts, []);
});

test('C against A: 37 → 35; against B: 39 → 35 with B’s fix of KAFKA-21297 lost and three new regressions', () => {
  const a = evaluate(initialState(), recordedVersion('C'));
  assert.deepEqual([a.before, a.after], [37, 35]);
  assert.deepEqual([...a.gained].sort(), ['KAFKA-21140', 'KAFKA-21298']);
  assert.deepEqual([...a.lost].sort(), ['KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876', 'KAFKA-21244']);
  const onB = { ...initialState(), active: recordedVersion('B') };
  const b = evaluate(onB, recordedVersion('C'));
  assert.deepEqual([b.before, b.after], [39, 35]);
  assert.deepEqual([...b.changed].sort(), ['KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876', 'KAFKA-21297']);
  assert.deepEqual(b.gained, []);
});

test('a correction is a protected reference that takes precedence over Jira and shows as a conflict', () => {
  // Overrule Jira on a ticket where B agrees with Jira: B now loses it, and it conflicts with memory.
  const overrule = correct(initialState(), { issueKey: 'KAFKA-21738', team: 'streams', reason: 'Owned by Streams' });
  const r = evaluate(overrule, recordedVersion('B'));
  assert.deepEqual([r.before, r.after], [36, 38]);
  assert.deepEqual(r.conflicts, ['KAFKA-21738']);
  const protectedState = correct(initialState(), protect);
  assert.deepEqual(evaluate(protectedState, recordedVersion('B')).conflicts, ['KAFKA-21244']);
  assert.deepEqual(evaluate(protectedState, recordedVersion('C')).conflicts, ['KAFKA-21244']);
});

test('correct replaces a ticket’s earlier correction, forget removes it, neither mutates the state', () => {
  const start = initialState();
  const once = correct(start, { ...protect, team: 'clients' });
  const twice = correct(once, protect);
  assert.deepEqual(start.corrections, []);
  assert.deepEqual(once.corrections, [{ ...protect, team: 'clients' }]);
  assert.deepEqual(twice.corrections, [protect]);
  assert.deepEqual(forget(twice, protect.issueKey).corrections, []);
  assert.deepEqual(twice.corrections, [protect]);
  assert.deepEqual(forget(start, 'KAFKA-21244'), start);
});

test('correct refuses an unknown ticket, a team outside the labels and a correction without a reason', () => {
  assert.throws(() => correct(initialState(), { ...protect, issueKey: 'KAFKA-1' }));
  assert.throws(() => correct(initialState(), { ...protect, team: 'core' }));
  assert.throws(() => correct(initialState(), { ...protect, reason: '  ' }));
});

test('evaluate never invents an answer: a missing, extra or unknown answer is refused', () => {
  const answers = recordedVersion('B').answers;
  const { ['KAFKA-21244']: _, ...missing } = answers;
  assert.throws(() => evaluate(initialState(), local(missing)), /KAFKA-21244/);
  assert.throws(() => evaluate(initialState(), local({ ...answers, 'KAFKA-1': 'streams' })));
  assert.throws(() => evaluate(initialState(), local({ ...answers, 'KAFKA-21244': 'Clients.' })));
  assert.throws(() => evaluate(initialState(), { ...recordedVersion('C'), answers }), /recorded/);
});

test('approve activates the candidate and dates the decision with the memory it was judged on', () => {
  const state = correct(initialState(), incident);
  const next = decide(state, recordedVersion('B'), 'approve', 'Reviewed KAFKA-21244', AT);
  assert.equal(next.active.id, 'B');
  assert.deepEqual(next.corrections, [incident]);
  assert.deepEqual(next.history, [{ at: AT, from: 'A', candidate: recordedVersion('B'), choice: 'approve', reason: 'Reviewed KAFKA-21244', corrections: [incident], snapshot: evaluate(state, recordedVersion('B')) }]);
  assert.equal(state.active.id, 'A');
  assert.ok(!Number.isNaN(Date.parse(decide(state, recordedVersion('B'), 'reject', '').history[0]!.at)));
});

test('reject keeps the active version and records the decision', () => {
  const next = decide(initialState(), recordedVersion('B'), 'reject', '', AT);
  assert.equal(next.active.id, 'A');
  assert.equal(next.history[0]!.choice, 'reject');
});

test('approve refuses a conflict with memory, an unjustified regression, an identical or incomplete version', () => {
  assert.throws(() => decide(correct(initialState(), protect), recordedVersion('B'), 'approve', 'Accept the risk'), /KAFKA-21244/);
  assert.throws(() => decide(initialState(), recordedVersion('B'), 'approve', '  '), /reason/i);
  assert.throws(() => decide(initialState(), recordedVersion('A'), 'approve', 'Again'), /active/);
  const { ['KAFKA-21298']: _, ...missing } = recordedVersion('B').answers;
  assert.throws(() => decide(initialState(), local(missing), 'approve', 'x'));
  assert.throws(() => decide(initialState(), local(missing), 'reject', 'x'));
});

test('approve without reason when nothing is lost; same answers with new wording is a real change', () => {
  const sameAnswers = local(recordedVersion('A').answers);
  assert.equal(decide(initialState(), sameAnswers, 'approve', '').active.id, 'local-1');
  const onB = decide(initialState(), recordedVersion('B'), 'approve', 'Reviewed', AT);
  const r = evaluate(onB, recordedVersion('A'));
  assert.deepEqual(r.gained, ['KAFKA-21244']);
});

test('restoreState round-trips a saved state, history and memory included', () => {
  let state = correct(initialState(), incident);
  state = decide(state, recordedVersion('C'), 'reject', 'Breaks three tickets', AT);
  state = decide(state, recordedVersion('B'), 'approve', 'Accept KAFKA-21244', AT);
  state = correct(state, protect);
  assert.deepEqual(restoreState(JSON.stringify(state)), state);
});

test('restoreState falls back to the initial state on missing or unreadable data', () => {
  for (const raw of [null, '', 'not json', '42', 'null', '[]', '{}']) assert.deepEqual(restoreState(raw), initialState(), String(raw));
});

test('restored data grants no privilege: the active version comes only from a valid human approval', () => {
  const approved = decide(initialState(), recordedVersion('B'), 'approve', 'Reviewed', AT);
  // An active version that no approval in the history explains.
  assert.equal(restoreState(JSON.stringify({ ...initialState(), active: recordedVersion('C') })).active.id, 'A');
  // A forged "recorded" version is not the recording.
  const forged = { ...approved, active: { ...recordedVersion('B'), answers: recordedVersion('A').answers } };
  forged.history = [{ ...approved.history[0]!, candidate: forged.active }];
  assert.equal(restoreState(JSON.stringify(forged)).active.id, 'A');
  // An approval that broke the rules when it was made (conflict with the memory of the time, no reason).
  const conflicting = { ...approved, history: [{ ...approved.history[0]!, corrections: [protect] }] };
  assert.equal(restoreState(JSON.stringify(conflicting)).active.id, 'A');
  const unjustified = { ...approved, history: [{ ...approved.history[0]!, reason: '' }] };
  assert.equal(restoreState(JSON.stringify(unjustified)).active.id, 'A');
  // An undated approval.
  const undated = { ...approved, history: [{ ...approved.history[0]!, at: 'yesterday' }] };
  assert.equal(restoreState(JSON.stringify(undated)).active.id, 'A');
});

test('restoreState keeps the valid part: history up to the first invalid entry, each valid correction', () => {
  let state: AgentState = decide(initialState(), recordedVersion('B'), 'approve', 'Reviewed', AT);
  state = decide(state, recordedVersion('C'), 'reject', 'Worse', AT);
  const broken = {
    ...state,
    corrections: [protect, { issueKey: 'KAFKA-1', team: 'streams', reason: 'x' }, { issueKey: 'KAFKA-21298', team: 'core', reason: 'x' }, 'junk'],
    history: [state.history[0], { ...state.history[1], from: 'A' }],
  };
  const restored = restoreState(JSON.stringify(broken));
  assert.equal(restored.active.id, 'B');
  assert.equal(restored.history.length, 1);
  assert.deepEqual(restored.corrections, [protect]);
});

test('every one of the 49 recorded cases is evaluated, none skipped', () => {
  assert.equal(keys.length, 49);
  for (const id of ['A', 'B', 'C'] as const) assert.deepEqual(Object.keys(recordedVersion(id).answers).sort(), [...keys].sort());
});

test('a decision keeps a snapshot of the score, the losses and the failed tests as judged then', () => {
  const state = correct(initialState(), incident);
  const rejected = decide(state, recordedVersion('B'), 'reject', 'Loses KAFKA-21244', AT);
  const snap = rejected.history[0]!.snapshot;
  assert.deepEqual(snap, evaluate(state, recordedVersion('B')));
  assert.deepEqual([snap.before, snap.after, snap.total], [37, 39, 49]);
  assert.deepEqual(snap.lost, ['KAFKA-21244']);
  // Later corrections do not rewrite what was seen at the time.
  const later = correct(rejected, protect);
  assert.deepEqual(later.history[0]!.snapshot.conflicts, []);
  assert.deepEqual(evaluate(later, recordedVersion('B')).conflicts, ['KAFKA-21244']);
  // The conflict case is kept too, on a rejected candidate.
  const blocked = decide(correct(initialState(), protect), recordedVersion('B'), 'reject', '', AT);
  assert.deepEqual(blocked.history[0]!.snapshot.conflicts, ['KAFKA-21244']);
});

test('restoreState gives an old entry without snapshot one, and replaces a forged or malformed snapshot', () => {
  const state = decide(correct(initialState(), incident), recordedVersion('B'), 'reject', '', AT);
  const expected = evaluate(correct(initialState(), incident), recordedVersion('B'));
  for (const snapshot of [undefined, null, 'junk', { ...expected, after: 49, lost: [] }, {}]) {
    const raw = JSON.parse(JSON.stringify(state));
    if (snapshot === undefined) delete raw.history[0].snapshot; else raw.history[0].snapshot = snapshot;
    const restored = restoreState(JSON.stringify(raw));
    assert.equal(restored.history.length, 1, String(snapshot));
    assert.deepEqual(restored.history[0]!.snapshot, expected, String(snapshot));
  }
});

test('previousDecision finds the latest decision on the same instructions and answers, none for another candidate', () => {
  let state = decide(initialState(), recordedVersion('B'), 'reject', 'First look', AT);
  state = decide(state, recordedVersion('B'), 'reject', 'Second look', '2026-12-11T11:00:00.000Z');
  assert.equal(previousDecision(state, recordedVersion('B'))!.reason, 'Second look');
  assert.equal(previousDecision(state, recordedVersion('C')), null);
  assert.equal(previousDecision(initialState(), recordedVersion('B')), null);
  // Same answers with other wording is another candidate.
  assert.equal(previousDecision(state, local(recordedVersion('B').answers)), null);
  assert.equal(previousDecision(state, { ...recordedVersion('B'), skill: 'Edited' }), null);
});
