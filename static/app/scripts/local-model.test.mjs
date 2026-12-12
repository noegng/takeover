import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCAL_MODEL_URL, runLocalReplay } from './local-model.mjs';

const skills = ['Skill one', 'Skill two'];
const answer = (text) => ({ ok: true, json: async () => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }) });
const routing = JSON.parse(readFileSync(new URL('../src/routing-run.json', import.meta.url), 'utf8'));

test('a local run sends the recorded masked input of a routing case to the loopback 7 B model only', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return answer(calls.length === 1 ? 'group-coordinator' : 'clients'); };
  const result = await runLocalReplay({ issueKey: 'KAFKA-21244', skills, fetchImpl });
  assert.deepEqual(result.decisions, ['group-coordinator', 'clients']);
  assert.equal(calls.length, 2);
  for (const { url, body } of calls) {
    assert.equal(url, LOCAL_MODEL_URL);
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(new URL(url).port, '18520');
    assert.equal(body.temperature, 0);
    assert.equal(body.seed, 42);
    assert.equal(body.max_tokens, 16);
    // Neither the key, the decision date nor today's components reach the model.
    assert.doesNotMatch(JSON.stringify(body.messages), /KAFKA-21244|component|2026-10-08T14:18:43\.236/i);
  }
  assert.deepEqual(result.input, routing.cases.find((c) => c.issueKey === 'KAFKA-21244').input);
  assert.equal(calls[0].body.messages[0].content, 'Skill one');
});

test('a local run refuses tickets that are not recorded routing cases, before any call', async () => {
  const fetchImpl = async () => assert.fail('no call expected');
  await assert.rejects(runLocalReplay({ issueKey: 'PROJ-1', skills, fetchImpl }), /^Error: not_a_sample:/);
  await assert.rejects(runLocalReplay({ issueKey: 'KAFKA-21244', skills: ['only one'], fetchImpl }), /^Error: invalid_input:/);
  await assert.rejects(runLocalReplay({ issueKey: 'KAFKA-21244', skills: ['a', ' '], fetchImpl }), /^Error: invalid_input:/);
});

test('an unreachable local model is reported as such, never as a decision', async () => {
  const fetchImpl = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(runLocalReplay({ issueKey: 'KAFKA-21244', skills, fetchImpl }), /^Error: local_model_unavailable:.*18520/);
});
