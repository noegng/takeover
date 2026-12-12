import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { LOCAL_MODEL_URL } from './local-model.mjs';
import { suggestSkill, replaySkill, handleProposal } from './proposal.mjs';

const routing = JSON.parse(readFileSync(new URL('../src/routing-run.json', import.meta.url), 'utf8'));
const [skillA] = routing.skills;
const answer = (text, finish = 'stop') => ({ ok: true, json: async () => ({ choices: [{ message: { content: text }, finish_reason: finish }] }) });
const correction = { issueKey: 'KAFKA-21298', team: 'streams', reason: 'Exactly-once processing belongs to the Streams runtime.' };
const LINE = 'If the ticket is about Kafka Streams processing guarantees, route it to streams.';

test('a suggestion sends only the corrected tickets, masked, and the active skill to the loopback 7 B model', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return answer(LINE); };
  const result = await suggestSkill({ skill: skillA, corrections: [{ ...correction, current: 'group-coordinator' }], fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LOCAL_MODEL_URL);
  assert.equal(calls[0].body.temperature, 0);
  assert.equal(calls[0].body.seed, 42);
  const prompt = JSON.stringify(calls[0].body.messages);
  const corrected = routing.cases.find((c) => c.issueKey === 'KAFKA-21298');
  assert.ok(prompt.includes(JSON.stringify(corrected.input.summary).slice(1, -1)), 'the corrected ticket title is shown');
  assert.match(prompt, /Exactly-once processing belongs to the Streams runtime/);
  assert.match(prompt, /group-coordinator/);
  assert.ok(prompt.includes(JSON.stringify(skillA).slice(1, -1)), 'the active skill is shown');
  // The control set stays hidden: no key, and no other ticket's title or Jira decision.
  assert.doesNotMatch(prompt, /KAFKA-\d+/);
  for (const other of routing.cases.filter((c) => c.issueKey !== 'KAFKA-21298')) {
    assert.ok(!prompt.includes(JSON.stringify(other.input.summary).slice(1, -1)), `${other.issueKey} leaked`);
  }
  // A complete, editable skill: the active text, the new line, then the label instruction last.
  assert.ok(result.skill.includes(LINE));
  assert.ok(result.skill.startsWith(skillA.replace(/\s*Answer with one label only:.*$/, '')));
  assert.ok(result.skill.endsWith('Answer with one label only: streams, clients, or group-coordinator.'));
});

test('a suggestion cleans the model wrapper but refuses an empty, cut, keyed or identical line', async () => {
  const once = (text, finish) => async () => answer(text, finish);
  const ok = await suggestSkill({ skill: skillA, corrections: [correction], fetchImpl: once(`Sentence to add: "${LINE}"\n\nThis keeps other tickets.`) });
  assert.ok(ok.skill.includes(` ${LINE} Answer with one label only`));
  const colon = 'If the ticket is about offsets: route it to group-coordinator.';
  const suggestion = await suggestSkill({ skill: skillA, corrections: [correction], fetchImpl: once(colon) });
  assert.ok(suggestion.skill.includes(colon));
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [correction], fetchImpl: once('  ') }), /^Error: invalid_suggestion:/);
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [correction], fetchImpl: once(LINE, 'length') }), /^Error: invalid_suggestion:/);
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [correction], fetchImpl: once('If it looks like KAFKA-21298, route it to streams.') }), /^Error: invalid_suggestion:/);
  const withLine = skillA.replace('Answer with one label only', `${LINE} Answer with one label only`);
  await assert.rejects(suggestSkill({ skill: withLine, corrections: [correction], fetchImpl: once(LINE) }), /^Error: invalid_suggestion:/);
});

test('a suggestion refuses missing corrections, unknown tickets and teams outside the labels, before any call', async () => {
  const fetchImpl = async () => assert.fail('no call expected');
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [], fetchImpl }), /^Error: invalid_input:/);
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [{ ...correction, issueKey: 'PROJ-1' }], fetchImpl }), /^Error: invalid_input:/);
  await assert.rejects(suggestSkill({ skill: skillA, corrections: [{ ...correction, team: 'core' }], fetchImpl }), /^Error: invalid_input:/);
  await assert.rejects(suggestSkill({ skill: ' ', corrections: [correction], fetchImpl }), /^Error: invalid_input:/);
});

test('a replay answers the 49 recorded cases in order with labels, as the recorded run did', async () => {
  const seen = [];
  const progress = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    return answer(seen.length % 2 ? 'Streams.' : 'clients');
  };
  const { answers } = await replaySkill({ skill: 'My skill', fetchImpl, onProgress: (done) => progress.push(done) });
  assert.deepEqual(Object.keys(answers), routing.cases.map((c) => c.issueKey));
  assert.equal(answers[routing.cases[0].issueKey], 'streams');
  assert.equal(answers[routing.cases[1].issueKey], 'clients');
  assert.deepEqual(progress, routing.cases.map((_, i) => i + 1));
  assert.ok(seen.every((b) => b.max_tokens === 16 && b.temperature === 0 && b.seed === 42 && b.messages[0].content === 'My skill'));
  assert.doesNotMatch(JSON.stringify(seen), /KAFKA-\d+/);
});

test('a replay fails on an unreadable answer or an absent model, never returns a partial candidate', async () => {
  await assert.rejects(replaySkill({ skill: 'x', fetchImpl: async () => answer('I think it is the broker') }), /^Error: unreadable_answer: KAFKA-\d+/);
  await assert.rejects(replaySkill({ skill: 'x', fetchImpl: async () => { throw new TypeError('fetch failed'); } }), /^Error: local_model_unavailable:.*18520/);
});

test('stop aborts a replay between cases and the in-flight model call', async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    if (calls === 3) {
      controller.abort();
      assert.equal(init.signal.aborted, true, 'the model call carries the stop signal');
      throw init.signal.reason;
    }
    return answer('streams');
  };
  await assert.rejects(replaySkill({ skill: 'x', fetchImpl, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 3);
});

async function serve(fetchImpl) {
  const server = createServer((req, res) => handleProposal(req, res, { fetchImpl }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
const post = (base, path, body, headers = {}, signal) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });

async function readLines(response) {
  const text = await response.text();
  return text.trim().split('\n').map(line => JSON.parse(line));
}

test('the dev route streams replay progress then one complete candidate', async () => {
  const { base, close } = await serve(async (url, init) => answer(JSON.parse(init.body).max_tokens === 16 ? 'streams' : LINE));
  try {
    const response = await post(base, '/replay', { skill: 'x' });
    assert.equal(response.status, 200);
    const lines = await readLines(response);
    assert.deepEqual(lines.slice(0, -1).map((l) => l.done), routing.cases.map((_, i) => i + 1));
    assert.equal(Object.keys(lines.at(-1).answers).length, 49);
    const suggestion = await post(base, '/suggest', { skill: skillA, corrections: [correction] });
    assert.equal(suggestion.status, 200);
  } finally { await close(); }
});

test('the dev route reports errors as JSON and refuses foreign hosts and non-JSON posts', async () => {
  const { base, close } = await serve(async () => answer('streams'));
  try {
    const bad = await post(base, '/suggest', { skill: skillA, corrections: [] });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /^invalid_input:/);
    // fetch cannot forge Host; a raw request can, as a DNS-rebinding page would.
    const rebinding = await new Promise((resolve, reject) => {
      const req = request(`${base}/replay`, { method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' } }, (r) => { r.resume(); resolve(r.statusCode); });
      req.on('error', reject);
      req.end('{"skill":"x"}');
    });
    assert.equal(rebinding, 403);
    const form = await fetch(`${base}/replay`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(form.status, 405);
    const unknown = await post(base, '/other', {});
    assert.equal(unknown.status, 404);
  } finally { await close(); }
});

test('closing the request stops the model call on the server', async () => {
  let calls = 0;
  const reached = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const { base, close } = await serve(async (url, init) => {
    calls += 1;
    if (calls < 2) return answer('streams');
    reached.resolve();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => { stopped.resolve(); reject(init.signal.reason); }));
  });
  try {
    const client = new AbortController();
    const response = post(base, '/replay', { skill: 'x' }, {}, client.signal).then((r) => r.text());
    await reached.promise;
    client.abort();
    await assert.rejects(response, { name: 'AbortError' });
    await stopped.promise;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls, 2, 'no model call after the stop');
  } finally { await close(); }
});

test('resume reuses only server-computed answers for the same instructions and clears a completed checkpoint', async () => {
  let calls = 0;
  const { base, close } = await serve(async () => {
    calls++;
    return answer(calls === 45 ? 'unknown' : calls < 45 ? 'streams' : 'clients');
  });
  async function run(body) {
    const response = await post(base, '/replay', body);
    return readLines(response);
  }
  try {
    const failed = await run({ skill: 'draft' });
    const resume = failed.at(-2).checkpoint;
    assert.equal(failed.at(-2).done, 44);
    assert.ok(resume);
    assert.ok(failed.at(-1).error);
    assert.ok(failed.every(line => !line.answers));
    const different = await run({skill:'other', resume});
    assert.equal(different[0].done, 1);
    const before = calls;
    const final = await run({skill:'draft', resume, answers:{'KAFKA-21298':'clients'}});
    assert.equal(calls - before, 5);
    assert.equal(final[0].done, 45);
    assert.equal(Object.keys(final.at(-1).answers).length, 49);
    assert.equal(final.at(-1).answers[routing.cases[0].issueKey], 'streams');
    assert.equal((await run({skill:'draft', resume}))[0].done, 1);
  } finally { await close(); }
});
