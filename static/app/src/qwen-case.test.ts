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

test('the card says it ran locally from the command line, scores 5/5 then 4/5, and names SHOP-6', () => {
  const html = qwenCaseView();
  const words = text(html);
  assert.match(html, /^<aside class="project-qwen" aria-labelledby="pj-qwen-title">/);
  assert.match(words, /Local CLI · Qwen2\.5-7B · 14 Dec 2026/);
  assert.match(words, /Prompts B and C break SHOP-6/);
  assert.match(words, /Prompt A 5\/5 Prompt B 4\/5 −1 Prompt C 4\/5 −1/);
  assert.match(words, /Both payment prompt edits misroute a shipping confirmation\. One shared test blocks both\./);
});

test('Inspect regression is a native disclosure: five rows, the broken answers named in words', () => {
  const html = qwenCaseView();
  const details = /<details class="project-qwen-detail" id="pj-qwen-inspect">[\s\S]*<\/details>/.exec(html)?.[0] ?? '';
  assert.match(details, /<summary>Inspect regression<\/summary>/);
  const body = /<tbody>([\s\S]*)<\/tbody>/.exec(details)?.[1] ?? '';
  assert.equal(body.match(/<tr/g)?.length, 5);
  const shop6 = /<tr[^>]*>(?:(?!<\/tr>)[\s\S])*SHOP-6[\s\S]*?<\/tr>/.exec(body)?.[0] ?? '';
  assert.match(shop6, /class="is-regressed"/);
  assert.equal(shop6.match(/class="project-qwen-miss"/g)?.length, 2);
  assert.match(text(shop6), /SHOP-6 Notifications match Checkout \(fails\) Checkout \(fails\)/);
  const words = text(details);
  assert.match(words, /“Shipping confirmation shows the wrong delivery date”/);
  assert.match(words, /Prompt B adds: “Retry logic lives in the payment service/);
  assert.match(words, /check-routing --shared/);
  assert.match(words, /node scripts\/replay-qwen\.mjs/);
  assert.match(words, /fictitious/);
});

test('the card disappears if the recording ever stopped blocking a candidate', () => {
  const healed = { ...recordedQwen, candidates: { B: recordedQwen.active, C: recordedQwen.active } };
  assert.equal(qwenCaseView(healed), '');
});
