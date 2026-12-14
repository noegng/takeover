import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAlternative, parseAlternative, parseSupport } from './rule-alternative.ts';

const RETRY = { term: 'retry', team: 'Payments' };
const ALT = {
  rule: { term: 'transaction', team: 'Payments' },
  text: 'Route tickets whose title mentions “transaction” to Payments.',
  measured: 6,
  counts: { fixes: 2, agrees: 1, breaks: 0, 'breaks-test': 0 },
  support: ['SHOP-2', 'SHOP-3'],
  outside: [{ key: 'SHOP-4', title: 'Transaction settlement report misses refunds', outcome: 'agrees' as const }],
};

test('support: absent means none (older server), malformed is refused', () => {
  assert.deepEqual(parseSupport(undefined), []);
  assert.deepEqual(parseSupport(['SHOP-2']), ['SHOP-2']);
  assert.equal(parseSupport([1]), null);
});

test('an alternative is accepted only when it is safer and keeps every supporting correction', () => {
  assert.deepEqual(parseAlternative(ALT, RETRY, ['SHOP-2', 'SHOP-3']), ALT);
  assert.equal(parseAlternative(undefined, RETRY, []), null);
  assert.equal(parseAlternative(null, RETRY, []), null);
  const bad = [
    { ...ALT, rule: { term: 'transaction', team: 'Checkout' } }, // another team
    { ...ALT, rule: RETRY }, // the same rule
    { ...ALT, counts: { ...ALT.counts, breaks: 1 } }, // a regression
    { ...ALT, counts: { ...ALT.counts, 'breaks-test': 1 } }, // a contradicted test
    { ...ALT, support: ['SHOP-2'] }, // loses SHOP-3
    { ...ALT, outside: [{ key: 'SHOP-4', title: 'x', outcome: 'breaks' }] },
    { ...ALT, outside: [{ key: 'SHOP-4', title: 'x', outcome: 'fixes' }] }, // a fix is always a supporting correction
    { ...ALT, outside: [{ key: 'SHOP-4', outcome: 'agrees' }] },
    { ...ALT, text: 7 },
  ];
  for (const v of bad) assert.equal(parseAlternative(v, RETRY, ['SHOP-2', 'SHOP-3']), null, JSON.stringify(v));
});

test('the wording separates the corrections behind it from other tickets and claims no generalisation', () => {
  const a = describeAlternative(ALT, ['SHOP-2', 'SHOP-3']);
  assert.equal(a.lead, '“transaction” → Payments keeps the corrections behind this rule (SHOP-2, SHOP-3) and contradicts no shared test.');
  assert.equal(a.outside, 'Other tickets matching “transaction”: SHOP-4 already agrees. It fixes no ticket beyond those corrections.');
  assert.match(a.caution, /Measured on 6 past titles\. Not evidence that it holds on new tickets\. Measuring it approves nothing\./);
  const none = describeAlternative({ ...ALT, outside: [] }, ['SHOP-2', 'SHOP-3']);
  assert.equal(none.outside, 'It mentions no other ticket, so nothing beyond those corrections is measured.');
  const two = describeAlternative({ ...ALT, outside: [ALT.outside[0]!, { key: 'SHOP-9', title: 't', outcome: 'agrees' as const }] }, ['SHOP-2', 'SHOP-3']);
  assert.match(two.outside, /^Other tickets matching “transaction”: SHOP-4, SHOP-9 already agree\./);
});

test('inconsistent counts or overlapping evidence cannot support an alternative', () => {
  const contradictory = [
    { ...ALT, measured: 2 },
    { ...ALT, counts: { ...ALT.counts, fixes: 3 } },
    { ...ALT, counts: { ...ALT.counts, agrees: -1 } },
    { ...ALT, outside: [] },
    { ...ALT, outside: [{ ...ALT.outside[0], key: 'SHOP-2' }] },
    { ...ALT, rule: { ...ALT.rule, term: ' ' } },
    { ...ALT, support: ['SHOP-2', 'SHOP-2'] },
  ];
  for (const data of contradictory) assert.equal(parseAlternative(data, RETRY, ['SHOP-2']), null);
  assert.equal(parseAlternative(ALT, RETRY, []), null);
});
