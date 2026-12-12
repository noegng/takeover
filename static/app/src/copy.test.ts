import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutLines, atCapture, elapsed, fieldsSeen, hookLine, incidentNote, limits } from './copy.ts';
import { recordedCase, recordedRouting } from './routing-data.ts';

const incident = recordedCase(recordedRouting.incident)!;

test('the hook names the incident and dates the priority change from the data, never earlier than it happened', () => {
  assert.equal(hookLine(incident, recordedRouting.labels), 'Skill A sends KAFKA-21298 to the wrong team. 44 seconds after triage, it became a Blocker.');
});

test('the hook drops the priority sentence when nothing changed after triage, and says so when Skill A was right', () => {
  const quiet = { ...incident, priority: { atDecision: 'Major', next: null } };
  assert.equal(hookLine(quiet, recordedRouting.labels), 'Skill A sends KAFKA-21298 to the wrong team.');
  const right = { ...quiet, answers: ['streams', 'streams'] as [string, string] };
  assert.equal(hookLine(right, recordedRouting.labels), 'Skill A sends KAFKA-21298 to the team Jira chose.');
});

test('elapsed reads seconds, minutes, hours or days', () => {
  assert.equal(elapsed(1_000), '1 second');
  assert.equal(elapsed(43_946), '44 seconds');
  assert.equal(elapsed(5 * 60_000), '5 minutes');
  assert.equal(elapsed(3 * 3_600_000), '3 hours');
  assert.equal(elapsed(4 * 86_400_000), '4 days');
});

test('the fields the agent saw are read from the recorded inputs: date, title, type and status', () => {
  assert.equal(fieldsSeen(recordedRouting.cases), 'date, title, type and status');
});

test('limits and notes are generated from the run, and say "at capture", not "today"', () => {
  const text = [limits(recordedRouting), ...aboutLines(recordedRouting), incidentNote(incident, recordedRouting)].join('\n');
  assert.match(limits(recordedRouting), /^Limits: 49 tickets, one project \(KAFKA\), the agent sees date, title, type and status only, Qwen2\.5-7B-Instruct run locally/);
  assert.ok(!/title only|today/i.test(text), text);
  assert.equal(atCapture(recordedRouting), 'At capture, 9 Dec 2026');
  assert.match(incidentNote(incident, recordedRouting), /At capture it was Resolved with priority Blocker; at triage it was Major\./);
});

test('the title says what the line fixed and broke, from the board', async () => {
  const { title, lead } = await import('./copy.ts');
  assert.equal(title(1, { fixed: 3, broken: 1 }), 'One line fixed 3 tickets and broke 1.');
  assert.equal(title(1, { fixed: 0, broken: 3 }), 'One line fixed nothing and broke 3.');
  assert.equal(title(2, { fixed: 1, broken: 0 }), 'A 2-line change fixed 1 ticket and broke none.');
  assert.ok(title(1, { fixed: 3, broken: 1 }).length <= 50);
  assert.equal(lead(recordedRouting), 'Replayed on 49 past Kafka tickets, each as Jira knew it before triage.');
});
