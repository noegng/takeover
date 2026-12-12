import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_SIZE, quickReasons, recurringPatterns, sessionProgress, sessionSummary, startSession, titleTerms,
} from './coaching.ts';
import { initialState } from './decision.ts';
import { recordedRouting } from './routing-data.ts';
import type { AgentState, Correction } from './takeover-types.ts';

const INCIDENT = 'KAFKA-21298';
const cases = recordedRouting.cases;
const active = initialState().active;
// Skill A disagrees with Jira on these 12 tickets, in data order.
const pending = cases.filter((c) => active.answers[c.issueKey] !== c.jira).map((c) => c.issueKey);
const withCorrections = (...list: Correction[]): AgentState => ({ ...initialState(), corrections: list });
const toJira = (issueKey: string, reason = 'Checked by a person'): Correction =>
  ({ issueKey, team: cases.find((c) => c.issueKey === issueKey)!.jira, reason });

// Real titles where Skill A answers group-coordinator and Jira says streams, all about Streams groups/assignors.
const STREAMS_GROUP = ['KAFKA-21591', 'KAFKA-21302', 'KAFKA-21308'];

test('titleTerms: lower-case words and adjacent pairs, without stop words, numbers or short words', () => {
  assert.deepEqual(titleTerms('Streams group joins rejected due to copartition topic ordering differences'),
    ['streams', 'group', 'joins', 'rejected', 'copartition', 'topic', 'ordering', 'differences',
      'streams group', 'group joins', 'joins rejected', 'copartition topic', 'topic ordering', 'ordering differences']);
  assert.deepEqual(titleTerms('kafka-streams-groups --describe --offsets'), ['streams', 'groups', 'describe', 'offsets',
    'streams groups', 'groups describe', 'describe offsets']);
  assert.deepEqual(titleTerms('StickyTaskAssignor: a full'), ['sticky', 'task', 'assignor', 'full', 'sticky task', 'task assignor']);
  assert.deepEqual(titleTerms('  '), []);
});

test('startSession: five pending tickets, incident first, in inbox order', () => {
  assert.equal(SESSION_SIZE, 5);
  const session = startSession(initialState());
  assert.equal(session.keys.length, 5);
  assert.equal(session.keys[0], INCIDENT);
  assert.deepEqual(session.keys.slice(1), pending.filter((k) => k !== INCIDENT).slice(0, 4));
});

test('startSession: corrected tickets are left out, skipped ones go last, fewer than five when few remain', () => {
  const state = withCorrections(...pending.slice(0, 9).map((k) => toJira(k)));
  const remaining = pending.slice(9);
  assert.deepEqual(startSession(state).keys.sort(), [...remaining].sort());
  const fresh = startSession(initialState(), { skipped: [INCIDENT] });
  assert.notEqual(fresh.keys[0], INCIDENT);
  assert.equal(fresh.keys.length, 5);
  const allSkipped = startSession(state, { skipped: remaining });
  assert.deepEqual(allSkipped.keys.sort(), [...remaining].sort());
  assert.deepEqual(startSession(withCorrections(...pending.map((k) => toJira(k)))).keys, []);
});

test('startSession: size is configurable and must be a positive integer', () => {
  assert.equal(startSession(initialState(), { size: 3 }).keys.length, 3);
  assert.throws(() => startSession(initialState(), { size: 0 }), /positive/);
});

test('sessionProgress: a frozen list, done when corrected, skipped ones after the others', () => {
  const session = startSession(initialState());
  const [a, b, c] = session.keys as [string, string, string];
  let p = sessionProgress(session, initialState(), []);
  assert.deepEqual(p, { done: [], left: session.keys, next: a, position: 1, total: 5, complete: false });

  p = sessionProgress(session, withCorrections(toJira(a)), [b]);
  assert.deepEqual(p.done, [a]);
  assert.equal(p.next, c, 'the skipped ticket waits');
  assert.equal(p.position, 2);

  const allButB = withCorrections(...session.keys.filter((k) => k !== b).map((k) => toJira(k)));
  p = sessionProgress(session, allButB, [b]);
  assert.equal(p.next, b, 'a skipped ticket comes back once the others are done');
  assert.equal(p.complete, false);

  p = sessionProgress(session, withCorrections(...session.keys.map((k) => toJira(k))), [b]);
  assert.deepEqual(p, { done: session.keys, left: [], next: null, position: 5, total: 5, complete: true });
});

test('sessionProgress: a correction outside the session does not count', () => {
  const session = startSession(initialState(), { size: 2 });
  const outside = pending.find((k) => !session.keys.includes(k))!;
  assert.deepEqual(sessionProgress(session, withCorrections(toJira(outside)), []).done, []);
});

test('recurringPatterns: corrections that move the same way share title terms on real Kafka titles', () => {
  const state = withCorrections(...STREAMS_GROUP.map((k) => toJira(k)));
  const [pattern, ...rest] = recurringPatterns(state);
  assert.equal(rest.length, 0);
  assert.equal(pattern!.from, 'group-coordinator');
  assert.equal(pattern!.to, 'streams');
  assert.deepEqual(pattern!.tickets, STREAMS_GROUP);
  // Terms in at least two of the titles, most titles first, the pair before the single words.
  assert.deepEqual(pattern!.terms, ['streams group', 'streams', 'group']);
  // Pending tickets where the agent gives the same answer and the title shares a term.
  assert.ok(pattern!.alsoAffects.includes('KAFKA-21140'), 'Add randomized testbed for streams group task assignors');
  assert.ok(pattern!.alsoAffects.every((k) => !STREAMS_GROUP.includes(k) && active.answers[k] === 'group-coordinator'));
});

test('recurringPatterns: one correction is not a pattern; agreeing with the agent is not a correction', () => {
  assert.deepEqual(recurringPatterns(withCorrections(toJira('KAFKA-21591'))), []);
  const agreeing = STREAMS_GROUP.map((issueKey) => ({ issueKey, team: 'group-coordinator', reason: 'Agent was right' }));
  assert.deepEqual(recurringPatterns(withCorrections(...agreeing)), []);
});

test('recurringPatterns: two corrections in the same direction without a shared term still recur, terms empty', () => {
  // KAFKA-21278 (interactive-queries.md) and KAFKA-21254 (regex subscription ACLs): both clients in Skill A.
  const state = withCorrections(
    { issueKey: 'KAFKA-21278', team: 'streams', reason: 'Docs of Streams' },
    { issueKey: 'KAFKA-21254', team: 'streams', reason: 'Odd but checked' },
  );
  const [pattern] = recurringPatterns(state);
  assert.equal(pattern!.from, 'clients');
  assert.equal(pattern!.to, 'streams');
  assert.deepEqual(pattern!.terms, []);
  assert.deepEqual(pattern!.alsoAffects, []);
});

test('recurringPatterns: larger groups first', () => {
  const state = withCorrections(
    ...STREAMS_GROUP.map((k) => toJira(k)),
    toJira('KAFKA-21583'), toJira('KAFKA-21254'), // clients → group-coordinator
  );
  const patterns = recurringPatterns(state);
  assert.deepEqual(patterns.map((p) => p.tickets.length), [3, 2]);
});

test('quickReasons: earlier reasons for the same team, the closest title first, then a pattern sentence', () => {
  const state = withCorrections(
    toJira('KAFKA-21591', 'Streams groups are run by the Streams runtime.'),
    toJira('KAFKA-21302', 'Copartition checks are a Streams group concern.'),
    toJira('KAFKA-21493', 'Unrelated reason for streams.'),
  );
  // KAFKA-21140: "Add randomized testbed for streams group task assignors", Skill A says group-coordinator.
  const reasons = quickReasons(state, 'KAFKA-21140', 'streams');
  assert.deepEqual(reasons, [
    'Copartition checks are a Streams group concern.', // as close as the next one, more recent
    'Streams groups are run by the Streams runtime.',
    'Titles about “streams group” go to Streams, not Group Coordinator.',
  ]);
  assert.deepEqual(quickReasons(state, 'KAFKA-21140', 'streams', 5).at(-1), 'Unrelated reason for streams.');
});

test('quickReasons: no history gives a sentence from the title and both teams, never empty, never duplicated', () => {
  const reasons = quickReasons(initialState(), INCIDENT, 'streams');
  assert.ok(reasons.length >= 1);
  assert.ok(reasons.every((r) => r.trim().length > 0));
  assert.equal(new Set(reasons.map((r) => r.toLowerCase())).size, reasons.length);
  assert.ok(reasons.some((r) => r.includes('Streams') && r.includes('Group Coordinator')));
});

test('quickReasons: the ticket own correction is not offered back, and an unknown ticket throws', () => {
  const state = withCorrections(toJira('KAFKA-21591', 'Own reason'));
  assert.ok(!quickReasons(state, 'KAFKA-21591', 'streams').includes('Own reason'));
  assert.throws(() => quickReasons(state, 'KAFKA-0', 'streams'), /not one of/);
});

test('sessionSummary: what the session changed and the patterns it touched', () => {
  const session = { keys: STREAMS_GROUP };
  const state = withCorrections(
    toJira('KAFKA-21591'), toJira('KAFKA-21302'),
    { issueKey: 'KAFKA-21308', team: 'group-coordinator', reason: 'Agent was right' },
  );
  const summary = sessionSummary(session, state);
  assert.deepEqual(summary.toJira, ['KAFKA-21591', 'KAFKA-21302']);
  assert.deepEqual(summary.keptAgent, ['KAFKA-21308']);
  assert.deepEqual(summary.other, []);
  assert.equal(summary.patterns.length, 1);
  assert.deepEqual(summary.patterns[0]!.tickets, ['KAFKA-21591', 'KAFKA-21302']);
});

test('first review offers an ownership reason before any saved examples', () => {
  assert.match(quickReasons(initialState(), INCIDENT, 'streams')[0]!, /task/i);
});
