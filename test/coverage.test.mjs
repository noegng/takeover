// Protection exercise: which Kafka tickets, once protected by a shared test, block versions B and C.
// The outcome is derived from measureImpact() alone, and checked here against the app's own decision engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks network access
import { correct, decide, evaluate, initialState, recordedVersion } from '../static/app/src/decision.ts';
import { recordedRouting as rec } from '../static/app/src/routing-data.ts';
import { measureImpact } from '../scripts/measure-impact.mjs';
import { protectionChoices, protectionOutcome, selections } from '../scripts/coverage.mjs';

const { kafka } = await measureImpact();

test('the choices are every ticket B or C regressed, plus the incident, flagged as such', () => {
  const choices = protectionChoices(kafka);
  const lost = new Set(kafka.candidates.flatMap((c) => c.lost));
  assert.deepEqual(choices.map((c) => c.key).sort(), [...lost, kafka.target].sort());
  assert.deepEqual(choices.filter((c) => c.incident).map((c) => c.key), [kafka.target]);
  assert.equal(choices.at(-1).key, kafka.target, 'the incident comes last, apart from the regressions');
  const k = choices.find((c) => c.key === 'KAFKA-21244');
  assert.deepEqual(k.regressedIn, ['B', 'C']);
  assert.deepEqual(choices.find((c) => c.incident).regressedIn, []);
  assert.deepEqual(choices.find((c) => c.incident).matchesJira, { B: true, C: true });
});

test('the two recorded protections come out as measureImpact() measured them', () => {
  for (const p of kafka.protection) {
    const out = protectionOutcome(kafka, p.tests);
    for (const r of p.results) {
      const v = out.results.find((x) => x.id === r.id);
      assert.equal(v.blocked, r.blocked, `${p.tests} ${r.id} blocked`);
      assert.equal(v.caught.length, r.caughtByTests, `${p.tests} ${r.id} caught`);
      assert.equal(v.caught.length + v.missed.length, r.regressions, `${p.tests} ${r.id} regressions`);
    }
  }
});

// The real engine, as measure-impact.mjs drives it: confirm Jira on each key, then try to approve with a reason.
function engine(keys, id) {
  const state = keys.reduce((s, issueKey) => correct(s, { issueKey, team: rec.cases.find((c) => c.issueKey === issueKey).jira, reason: 'Confirmed.' }), initialState());
  const version = recordedVersion(id);
  const { lost, conflicts } = evaluate(state, version);
  let blocked = false;
  try {
    decide(state, version, 'approve', 'Accepting the listed losses.', '2026-12-12T00:00:00.000Z');
  } catch {
    blocked = true;
  }
  return { blocked, conflicts: [...conflicts].sort(), caught: lost.filter((k) => conflicts.includes(k)).sort(), missed: lost.filter((k) => !conflicts.includes(k)).sort() };
}

test('every selection the page offers matches the decision engine, for B and C separately', () => {
  const all = selections(protectionChoices(kafka).map((c) => c.key));
  assert.equal(all.length, 2 ** protectionChoices(kafka).length);
  for (const keys of all) {
    for (const r of protectionOutcome(kafka, keys).results) {
      const e = engine(keys, r.id);
      const name = `[${keys}] ${r.id}`;
      assert.equal(r.blocked, e.blocked, `${name} blocked`);
      assert.deepEqual([...r.conflicts].sort(), e.conflicts, `${name} conflicts`);
      assert.deepEqual([...r.caught].sort(), e.caught, `${name} caught`);
      assert.deepEqual([...r.missed].sort(), e.missed, `${name} missed`);
    }
  }
});

test('protecting nothing blocks nothing and misses every regression', () => {
  for (const r of protectionOutcome(kafka, []).results) {
    const c = kafka.candidates.find((x) => x.id === r.id);
    assert.equal(r.blocked, false);
    assert.deepEqual(r.caught, []);
    assert.deepEqual(r.missed, c.lost);
  }
});

test('non-drift: the outcome follows the measure, including a version that still misroutes the incident', () => {
  const changed = structuredClone(kafka);
  const b = changed.candidates.find((c) => c.id === 'B');
  // B no longer fixes the incident: one fewer match overall, the same held-out score.
  b.gained = b.gained.filter((k) => k !== changed.target);
  b.after -= 1;
  const choices = protectionChoices(changed);
  assert.deepEqual(choices.find((c) => c.incident).matchesJira, { B: false, C: true });
  const out = protectionOutcome(changed, [changed.target]);
  assert.deepEqual(out.results.map((r) => [r.id, r.blocked, r.conflicts]), [['B', true, [changed.target]], ['C', false, []]]);
});

test('an unknown ticket is refused instead of guessed', () => {
  assert.throws(() => protectionOutcome(kafka, ['KAFKA-1']), /KAFKA-1/);
});

test('selections lists every subset once, in the order of the keys', () => {
  assert.deepEqual(selections(['x', 'y']), [[], ['x'], ['y'], ['x', 'y']]);
});
