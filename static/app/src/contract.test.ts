import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError, explainFailure, formatInput, parseReplayResult, validateForm, type FormValues } from './contract.ts';

const valid: FormValues = {
  issueKey: 'kafka-14040',
  cutoff: '2022-07-03T15:18:02.558+00:00',
  skill1: 'Skill one',
  skill2: 'Skill two',
};

test('validateForm builds the exact bridge payload, uppercasing the key and keeping skills verbatim', () => {
  const v = validateForm({ ...valid, skill1: '  keep my spacing \n' });
  assert.deepEqual(v, {
    ok: true,
    request: { issueKey: 'KAFKA-14040', cutoff: '2022-07-03T15:18:02.558+00:00', skills: ['  keep my spacing \n', 'Skill two'] },
  });
});

test('validateForm reports every empty field at once', () => {
  const v = validateForm({ issueKey: ' ', cutoff: '', skill1: '', skill2: '  ' });
  assert.equal(v.ok, false);
  assert.deepEqual(v.ok ? [] : Object.keys(v.errors).sort(), ['cutoff', 'issueKey', 'skill1', 'skill2']);
});

test('validateForm rejects keys that are not Jira keys', () => {
  for (const issueKey of ['KAFKA', '14040', 'KAFKA-0', 'KAFKA 14040', '-12']) {
    const v = validateForm({ ...valid, issueKey });
    assert.equal(v.ok, false, issueKey);
  }
});

test('validateForm requires an ISO time zone and a real date', () => {
  for (const cutoff of ['2022-07-03', '2022-07-03T15:18:02', '2022-07-03 15:18:02Z', '2022-02-31T10:00:00Z', 'yesterday', '2022-07-03T15:18:02.5581Z', '2022-07-03T15:18:02+24:00']) {
    assert.equal(validateForm({ ...valid, cutoff }).ok, false, cutoff);
  }
  for (const cutoff of ['2022-07-03T15:18:02Z', '2022-07-03T15:18:02+23:59', '2022-07-03T15:18:02.5+02:00', '2022-07-03T15:18:02.559+0000']) {
    assert.equal(validateForm({ ...valid, cutoff }).ok, true, cutoff);
  }
});

test('validateForm caps a skill at 10,000 characters', () => {
  const v = validateForm({ ...valid, skill2: 'x'.repeat(10_001) });
  assert.equal(v.ok, false);
  assert.match(v.ok ? '' : (v.errors.skill2 ?? ''), /10,000/);
});

const INPUT = { asOf: '2026-10-19T18:06:21.345Z', summary: 'Pending offset resets are lost', issueType: 'Bug', status: 'Open' };

test('parseReplayResult accepts the contract shape: the four masked fields and two non-empty decisions', () => {
  assert.deepEqual(parseReplayResult({ input: INPUT, decisions: ['A', ' B\n'] }), { ok: true, result: { input: INPUT, decisions: ['A', ' B\n'] } });
});

test('parseReplayResult rejects anything off contract', () => {
  for (const bad of [null, 'x', [], {}, { input: INPUT }, { input: INPUT, decisions: ['one'] }, { input: INPUT, decisions: ['a', 'b', 'c'] }, { input: INPUT, decisions: ['a', 2] }, { decisions: ['a', 'b'] }]) {
    assert.equal(parseReplayResult(bad).ok, false, JSON.stringify(bad));
  }
});

test('parseReplayResult rejects a null, free-form or incomplete input, and empty decisions', () => {
  const { asOf: _a, ...noDate } = INPUT;
  for (const input of [null, 'text', {}, { a: 1 }, noDate, { ...INPUT, priority: 'Major' }, { ...INPUT, asOf: 'yesterday' }, { ...INPUT, summary: 7 }, { ...INPUT, issueType: '' }, { ...INPUT, status: '  ' }]) {
    const parsed = parseReplayResult({ input, decisions: ['a', 'b'] });
    assert.equal(parsed.ok, false, JSON.stringify(input));
    assert.match(parsed.ok ? '' : parsed.message, /input/);
  }
  for (const decisions of [['', ''], ['a', ' '], ['\n', 'b']]) {
    const parsed = parseReplayResult({ input: INPUT, decisions });
    assert.equal(parsed.ok, false, JSON.stringify(decisions));
    assert.match(parsed.ok ? '' : parsed.message, /empty/);
  }
});

test('explainFailure turns the resolver billing refusal into a sentence a juror can act on', () => {
  const from = 'Error: billing_disabled: Billed model calls are off for this app (0 € mode). Nothing was read or run.';
  assert.match(explainFailure(from), /^Billed runs are turned off on this installation/);
  assert.match(explainFailure(from), /recorded run/);
  assert.equal(explainFailure('not_found: Issue does not exist.'), 'not_found: Issue does not exist.');
});

test('describeError reads Error, string and plain-object rejections, with a fallback', () => {
  assert.equal(describeError(new Error(' boom ')), 'boom');
  assert.equal(describeError('plain'), 'plain');
  assert.equal(describeError({ message: 'from resolver' }), 'from resolver');
  assert.match(describeError(undefined), /without a message/);
  assert.match(describeError(new Error('')), /without a message/);
});

test('formatInput prints strings as is and objects as indented JSON', () => {
  assert.equal(formatInput('raw'), 'raw');
  assert.equal(formatInput({ a: 1 }), '{\n  "a": 1\n}');
});

test('validateSkills checks the two skills alone, with the same messages as the full form', async () => {
  const { validateSkills } = await import('./contract.ts');
  assert.deepEqual(validateSkills('a', ' b '), { ok: true, skills: ['a', ' b '] });
  const v = validateSkills('', 'x'.repeat(10_001));
  assert.equal(v.ok, false);
  assert.deepEqual(v.ok ? {} : v.errors, { skill1: 'Write the text of skill 1.', skill2: 'Skill 2 is over 10,000 characters.' });
});

test('validateSkills names the skills as the page labels them', async () => {
  const { validateSkills } = await import('./contract.ts');
  const v = validateSkills(' ', 'x'.repeat(10_001), ['Skill A', 'Skill B']);
  assert.deepEqual(v.ok ? {} : v.errors, { skill1: 'Write the text of Skill A.', skill2: 'Skill B is over 10,000 characters.' });
});
