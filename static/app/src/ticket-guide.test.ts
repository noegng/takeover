import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordedRouting } from './routing-data.ts';
import { ticketGuide } from './ticket-guide.ts';

const cases = recordedRouting.cases;
const words = (text: string) => text.trim().split(/\s+/).length;

test('covers every recorded ticket, including the A disagreements and KAFKA-21244', () => {
  assert.equal(cases.length, 49);
  const priority = cases.filter(c => c.answers[0] !== c.jira).map(c => c.issueKey);
  assert.equal(priority.length, 12);
  for (const key of [...priority, 'KAFKA-21244']) assert.doesNotThrow(() => ticketGuide(key), key);
  for (const c of cases) assert.doesNotThrow(() => ticketGuide(c.issueKey), c.issueKey);
  assert.throws(() => ticketGuide('KAFKA-1'), /no guide for KAFKA-1/);
});

test('each clue is an exact, partial fragment of the title the agent saw', () => {
  for (const c of cases) {
    const { clue } = ticketGuide(c.issueKey);
    assert.ok(clue.trim() === clue && clue.length > 0, c.issueKey);
    assert.ok(c.input.summary.includes(clue), `${c.issueKey}: “${clue}” not in “${c.input.summary}”`);
    assert.ok(clue.length < c.input.summary.trim().length, `${c.issueKey}: clue is the whole title`);
  }
});

test('plain titles are short, specific and distinct from the raw title', () => {
  const seen = new Set<string>();
  for (const c of cases) {
    const { plain } = ticketGuide(c.issueKey);
    const n = words(plain);
    assert.ok(n >= 7 && n <= 14, `${c.issueKey}: ${n} words`);
    assert.notEqual(plain.toLowerCase(), c.input.summary.trim().toLowerCase(), c.issueKey);
    assert.ok(!/[.!]$/.test(plain), `${c.issueKey}: plain is a title, no final punctuation`);
    assert.ok(!seen.has(plain), `${c.issueKey}: duplicate plain title`);
    seen.add(plain);
  }
});

test('questions are short open questions that do not leak the decision', () => {
  const labels = recordedRouting.labels;
  for (const c of cases) {
    const guide = ticketGuide(c.issueKey);
    assert.ok(guide.question.endsWith('?'), c.issueKey);
    assert.ok(words(guide.question) <= 22, `${c.issueKey}: question too long`);
    for (const text of Object.values(guide)) {
      assert.doesNotMatch(text, /KAFKA-\d|jira|component|the (ai|agent|model)\b|skill [AB]\b/i, c.issueKey);
      // Team labels appear only as candidates in a question, never as a bare verdict.
      assert.ok(!labels.some(label => text.trim().toLowerCase() === label), c.issueKey);
    }
    assert.doesNotMatch(guide.question, /\b(belongs to|owned by|should go to|route (it )?to)\b/i, c.issueKey);
  }
});
