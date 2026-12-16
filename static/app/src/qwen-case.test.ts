import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addedSentences, qwenCase, qwenCaseView, recordedQwen } from './qwen-case.ts';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');

test('the recorded Qwen run: prompts B and C each drop SHOP-6 and are blocked by the five shared tests', () => {
  const { comparisons } = qwenCase();
  assert.deepEqual(comparisons.map((c) => c.prompt), ['B', 'C']);
  for (const c of comparisons) {
    assert.equal(c.verdict, 'BLOCKED');
    assert.deepEqual(c.score, { total: 5, matches: [5, 4] });
    assert.deepEqual(c.regressions, ['SHOP-6']);
    assert.deepEqual(c.failedTests, ['SHOP-6']);
    assert.deepEqual(c.changed, ['SHOP-6']);
  }
});

test('five rows in export order: the test, then what prompts A, B and C answered', () => {
  const { rows } = qwenCase();
  assert.deepEqual(rows.map((r) => r.key), ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-5', 'SHOP-6']);
  assert.deepEqual(rows.at(-1), { key: 'SHOP-6', expected: 'Notifications', answers: { A: 'Notifications', B: 'Checkout', C: 'Checkout' } });
});

test('a candidate that matches every test passes, so the verdict is computed, never typed', () => {
  const fixed = { ...recordedQwen, candidates: { ...recordedQwen.candidates, C: recordedQwen.active } };
  const [b, c] = qwenCase(fixed).comparisons;
  assert.equal(b!.verdict, 'BLOCKED');
  assert.equal(c!.verdict, 'PASS');
  assert.deepEqual(c!.regressions, []);
});

test('each prompt shows only the sentence it adds to prompt A', () => {
  const { A, B, C } = recordedQwen.prompts;
  assert.deepEqual(addedSentences(A, B), ['Retry logic lives in the payment service, so tickets about a retry go to Payments.']);
  assert.match(addedSentences(A, C).join(' '), /a retry of an email or message stays with Notifications\.$/);
  assert.deepEqual(addedSentences(A, A), []);
});

test('the incident compares a recorded edit with the test before opening the review', () => {
  const html = qwenCaseView();
  assert.match(text(html), /fix payments.*break shipping/);
  assert.match(text(html), /SHOP-6 Failed Shipping confirmation shows the wrong delivery date/);
  assert.match(text(html), /Shared test Notifications → Prompt B Checkout/);
  assert.match(text(html), /5\/5 → 4\/5/);
  assert.match(text(html), /Prompt B blocked/);
  assert.match(html, /<button [^>]*id="pj-qwen-inspect"/);
});

test('both prompt reviews start on the regression and expose all five outcomes and the exact edit', () => {
  for (const prompt of ['B', 'C'] as const) {
    const html = qwenCaseView(recordedQwen, { review: true, prompt });
    assert.equal(html.match(/data-act="qwen-ticket"/g)?.length, 5);
    assert.match(html, /data-key="SHOP-6" aria-pressed="true"/);
    const visible = html.split('<details>')[0]!;
    assert.equal(visible.match(/class="qr-match"/g)?.length, 4);
    assert.equal(visible.match(/class="qr-fail"/g)?.length, 2);
    assert.ok(text(visible).includes('Prompt ' + prompt + ' blocked'));
    assert.ok(text(visible).includes(addedSentences(recordedQwen.prompts.A, recordedQwen.prompts[prompt]).join(' ')));
    assert.match(text(html), /Qwen2.5-7B · 14 Dec 2026/);
    assert.match(text(html), /node scripts\/replay-qwen.mjs/);
    assert.match(text(html), /fictitious/);
    const match = qwenCaseView(recordedQwen, { review: true, prompt, ticket: 'SHOP-1' });
    assert.match(text(match), /SHOP-1 Passed .*Shared test Notifications → Prompt [BC] Notifications/);
  }
});

test('the card disappears if the recording ever stopped blocking a candidate', () => {
  const healed = { ...recordedQwen, candidates: { B: recordedQwen.active, C: recordedQwen.active } };
  assert.equal(qwenCaseView(healed), '');
});
