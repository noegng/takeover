import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOrigin, describeSuggestion, parseActiveRules, parseSuggestion, titleProblem } from './routing-advice.ts';

const rule = (term: string, team: string, id = `r-${term}`) => ({ term, team, at: '2026-12-12T10:00:00Z', id });

test('activeRules: absent means none, malformed is refused rather than shown', () => {
  assert.deepEqual(parseActiveRules(undefined), []);
  assert.deepEqual(parseActiveRules([rule('transaction', 'Payments')]), [rule('transaction', 'Payments')]);
  for (const bad of [null, 'x', [{ term: 'x', team: 'A', at: 'now' }], [{ ...rule('x', 'A'), id: '' }]]) assert.equal(parseActiveRules(bad), null);
});

test('suggest: a team is accepted only from a test or a rule, never guessed', () => {
  assert.deepEqual(parseSuggestion({ source: 'rule', team: 'Payments', matches: [rule('transaction', 'Payments')] }), { source: 'rule', team: 'Payments', matches: [rule('transaction', 'Payments')] });
  assert.deepEqual(parseSuggestion({ source: 'none', team: null, matches: [] }), { source: 'none', team: null, matches: [] });
  assert.equal(parseSuggestion({ source: 'conflict', team: 'Payments', matches: [] }), null, 'a conflict never carries a team');
  assert.equal(parseSuggestion({ source: 'rule', team: null, matches: [] }), null);
  assert.equal(parseSuggestion({ source: 'guess', team: 'A', matches: [] }), null);
  assert.equal(parseSuggestion({ source: 'none', team: null }), null);
});

test('titles are checked with the server’s bounds before anything is sent', () => {
  assert.equal(titleProblem('  '), 'Write a ticket title to try.');
  assert.match(titleProblem('x'.repeat(256)), /255 characters or fewer \(it has 256\)/);
  assert.equal(titleProblem(`  ${'x'.repeat(255)}  `), '');
});

test('each source is explained in words: test first, rule with its term, and the two cases that need a person', () => {
  const s = (source: string, team: string | null, matches: ReturnType<typeof rule>[]) => parseSuggestion({ source, team, matches })!;
  assert.deepEqual(describeSuggestion(s('rule', 'Payments', [rule('transaction', 'Payments')]), 'This title'), {
    tone: 'go', title: 'Payments · from an approved rule', detail: 'This title mentions “transaction”, and the active rule sends those titles to Payments. A recommendation only: Jira is not changed.',
  });
  assert.match(describeSuggestion(s('test', 'Notifications', [rule('retry', 'Payments')]), 'SHOP-3').detail, /SHOP-3 has a shared test saved by your team\. Tests come first.*“retry” → Payments/);
  const conflict = describeSuggestion(s('conflict', null, [rule('refund', 'Payments'), rule('email', 'Notifications')]), 'This title');
  assert.equal(conflict.tone, 'stop');
  assert.match(conflict.detail, /“refund” → Payments, “email” → Notifications\. No team is recommended/);
  assert.match(describeSuggestion(s('unavailable', null, [rule('ledger', 'Ledger')]), 'This title', ['Payments']).detail, /“ledger” → Ledger targets a component this project no longer has/);
  assert.match(describeSuggestion(s('none', null, []), 'This title').detail, /No shared test and no active rule covers this title\. A person chooses/);
});

test('a check verdict says whether it comes from a shared test or an approved rule', () => {
  assert.equal(checkOrigin({ verdict: 'blocked', tests: [{ team: 'Ledger' }] }), 'by shared test');
  assert.equal(checkOrigin({ verdict: 'untested', tests: [] }), 'no shared test or active rule');
  assert.equal(checkOrigin({ verdict: 'pass', tests: [], source: 'rule', team: 'Payments', matches: [rule('transaction', 'Payments')] }), 'by approved rule “transaction” → Payments');
  assert.equal(checkOrigin({ verdict: 'untested', tests: [], source: 'conflict', team: null, matches: [rule('a', 'X'), rule('b', 'Y')] }), 'active rules disagree, a person decides');
});

test('incoherent matches cannot turn into a confident routing answer', () => {
  const a = rule('refund', 'Payments');
  assert.equal(parseSuggestion({ source: 'rule', team: 'Ledger', matches: [a] }), null);
  assert.equal(parseSuggestion({ source: 'rule', team: 'Payments', matches: [] }), null);
  assert.equal(parseSuggestion({ source: 'conflict', team: null, matches: [a] }), null);
  assert.equal(parseSuggestion({ source: 'none', team: null, matches: [a] }), null);
});
