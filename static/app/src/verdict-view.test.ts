import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correct, decide, evaluate, initialState, recordedVersion } from './decision.ts';
import { overlap, verdictKind, verdictView } from './verdict-view.ts';
import type { AgentState, Report, Version, ViewModel } from './takeover-types.ts';

function vm(state: AgentState, candidate: Version | null, extra: Partial<ViewModel> = {}): ViewModel {
  return {
    state, candidate, report: candidate ? evaluate(state, candidate) : null,
    draft: candidate?.skill ?? state.active.skill, localAvailable: false, busy: null, progress: 0, error: '', notice: '', ...extra,
  };
}

const B = recordedVersion('B');
const report = (r: Partial<Report>): Report => ({ before: 10, after: 10, total: 49, changed: [], gained: [], lost: [], conflicts: [], ...r });
const text = (html: string) => html.replace(/<\/(dt|dd|span)>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

test('verdict kind: a failed test blocks before any loss, a loss before a gain', () => {
  assert.equal(verdictKind(report({ conflicts: ['K-1'], lost: ['K-2'], after: 12 })), 'blocked');
  assert.equal(verdictKind(report({ lost: ['K-2'], after: 12 })), 'risk');
  assert.equal(verdictKind(report({ gained: ['K-3'], after: 11 })), 'better');
  assert.equal(verdictKind(report({})), 'same');
});

test('nothing to judge draws nothing', () => {
  assert.equal(verdictView(vm(initialState(), null)), '');
});

test('B against A: focusable h1, before and after, an example ticket link and the jump to the decision', () => {
  const v = vm(initialState(), B);
  const r = v.report!;
  const html = verdictView(v);
  assert.match(html, /<h1 id="ws-title" tabindex="-1">Version B /);
  assert.ok(text(html).includes(`Version A ${r.before}/${r.total}`), 'before figure');
  assert.ok(text(html).includes(`Version B ${r.after}/${r.total}`), 'after figure');
  assert.match(html, /data-act="jump"/);
  assert.match(html, /Limits:/);
  const key = r.conflicts[0] ?? r.lost[0] ?? r.gained[0];
  if (key) assert.ok(html.includes(`href="#${key}"`), 'example links to its ticket');
  assert.ok(text(html).includes('None saved yet'), 'no tests before any correction');
});

test('a correction B contradicts is the failed test shown first', () => {
  const key = Object.keys(B.answers).find((k) => B.answers[k] !== 'streams')!;
  const state = correct(initialState(), { issueKey: key, team: 'streams', reason: 'Owned by streams' });
  const html = verdictView(vm(state, B));
  assert.match(html, /class="verdict is-blocked"/);
  assert.match(html, /Version B fails one of your tests/);
  assert.match(html, /Failed test/);
  assert.ok(html.includes(`href="#${key}"`));
  assert.ok(text(html).includes('0/1 hold'));
});

test('tickets beyond the examples are counted apart from the examples', () => {
  const state = initialState();
  const v = { ...vm(state, B), report: report({ before: 10, after: 12, changed: ['KAFKA-21738', 'KAFKA-21726'], gained: ['KAFKA-21738', 'KAFKA-21726'] }), examples: ['KAFKA-21738'] };
  const t = text(verdictView(v));
  assert.ok(t.includes('Beyond your 1 example 1 fixed, 0 broken'), t);
  assert.match(t, /Version B fixes 2 tickets and breaks none/);
  assert.match(t, /Example fix/);
  assert.ok(!text(verdictView({ ...v, examples: [] })).includes('Beyond your'));
});

test('a loss with a better score says both', () => {
  const v = { ...vm(initialState(), B), report: report({ before: 10, after: 12, changed: ['KAFKA-21738'], lost: ['KAFKA-21738'], gained: ['KAFKA-21726', 'KAFKA-21671', 'KAFKA-21738'].slice(0, 2) }) };
  const html = verdictView(v);
  assert.match(html, /is better overall but breaks 1 ticket/);
  assert.match(html, /Example risk/);
  assert.match(html, /is-after score-up/);
  assert.ok(html.includes('href="#KAFKA-21738"'));
});

test('summaries and names are escaped', () => {
  const evil: Version = { ...B, id: 'local-<x>', source: 'local' };
  assert.ok(!verdictView(vm(initialState(), evil)).includes('<x>'));
});

test('recorded scores distinguish preset rules from the reference changed by review', () => {
  const state = correct(initialState(), {issueKey:'KAFKA-21244',team:'clients',reason:'Client library'});
  const html = text(verdictView(vm(state,B)));
  assert.match(html,/Recorded results.*predates your choices/);
  assert.match(html,/Jira with 1 saved decision/);
  assert.match(html,/KAFKA-21244/);
});

test('overlap lists the tickets counted both as a failed test and as a broken ticket', () => {
  assert.deepEqual(overlap(report({ conflicts: ['K-1', 'K-2'], lost: ['K-2', 'K-3'] })), ['K-2']);
  assert.deepEqual(overlap(report({ conflicts: ['K-1'], lost: ['K-3'] })), []);
});

test('a test and a regression on the same ticket is said once, with a link', () => {
  // A agrees with Jira on KAFKA-21244, B loses it: protecting it makes it both a failed test and a broken ticket.
  const state = correct(initialState(), { issueKey: 'KAFKA-21244', team: recordedVersion('A').answers['KAFKA-21244']!, reason: 'Broker-side' });
  const html = verdictView(vm(state, B));
  assert.match(html, /class="verdict-overlap"/);
  assert.ok(html.includes('<a class="fig" href="#KAFKA-21244">'));
  const t = text(html);
  assert.match(t, /1 of them also a failed test/);
  assert.match(t, /KAFKA-21244 is both a failed test and a broken ticket/);
  // No overlap, no note.
  assert.ok(!verdictView(vm(initialState(), B)).includes('verdict-overlap'));
});

test('a rejected candidate shows the earlier decision with its snapshot and a link to #history', () => {
  const rejected = decide(initialState(), B, 'reject', 'Loses <b>KAFKA-21244</b>', '2026-12-11T12:00:00.000Z');
  const html = verdictView(vm(rejected, B));
  assert.match(html, /class="verdict-earlier"/);
  assert.match(html, /href="#history"/);
  const t = text(html);
  assert.match(t, /You rejected Version B on 1[12] Dec: 37 to 39 of 49 against Version A, 1 ticket broken, 0 tests failed\./);
  assert.ok(html.includes('Loses &#60;b&#62;KAFKA-21244'), 'reason is escaped');
  assert.ok(!t.includes('scores above differ'), 'same situation, no warning');
  // Nothing changed for another candidate or without history.
  assert.ok(!verdictView(vm(rejected, recordedVersion('C'))).includes('verdict-earlier'));
  assert.ok(!verdictView(vm(initialState(), B)).includes('verdict-earlier'));
});

test('the earlier decision warns when the tests changed since', () => {
  const rejected = decide(initialState(), B, 'reject', '', '2026-12-11T12:00:00.000Z');
  const later = correct(rejected, { issueKey: 'KAFKA-21244', team: recordedVersion('A').answers['KAFKA-21244']!, reason: 'Broker-side' });
  const t = text(verdictView(vm(later, B)));
  assert.match(t, /You rejected Version B/);
  assert.match(t, /scores above differ now/);
  assert.ok(!t.includes('Reason:'), 'no empty reason');
});
