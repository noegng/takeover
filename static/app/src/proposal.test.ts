import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggest, replay } from './proposal.ts';
import { recordedRouting } from './routing-data.ts';
import type { Version } from './takeover-types.ts';

const keys = recordedRouting.cases.map((c) => c.issueKey);
const active: Version = { id: 'A', skill: recordedRouting.skills[0], source: 'recorded', answers: Object.fromEntries(recordedRouting.cases.map((c) => [c.issueKey, c.answers[0]])) };
const all = (team: string) => Object.fromEntries(keys.map((k) => [k, team]));
const never = new AbortController().signal;

type Call = { url: string; body: unknown; signal: AbortSignal | undefined };
function stubFetch(respond: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const call = { url, body: JSON.parse(String(init.body)), signal: init.signal ?? undefined };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const lines = (...parts: unknown[]) => new Response(parts.map((p) => `${JSON.stringify(p)}\n`).join(''), { status: 200 });

test('suggest posts the active skill and each correction with the active answer, and returns the complete skill', async () => {
  const calls = stubFetch(() => json(200, { skill: 'New full skill.' }));
  const skill = await suggest(active, [{ issueKey: 'KAFKA-21298', team: 'streams', reason: 'EOS is Streams.' }], never);
  assert.equal(skill, 'New full skill.');
  assert.equal(calls[0]!.url, '/__proposal/suggest');
  assert.deepEqual(calls[0]!.body, { skill: active.skill, corrections: [{ issueKey: 'KAFKA-21298', team: 'streams', reason: 'EOS is Streams.', current: active.answers['KAFKA-21298'] }] });
});

test('suggest reports the server error and refuses an unreadable answer', async () => {
  stubFetch(() => json(400, { error: 'local_model_unavailable: Start it.' }));
  await assert.rejects(suggest(active, [], never), /^Error: local_model_unavailable: Start it\.$/);
  stubFetch(() => json(200, { skill: '' }));
  await assert.rejects(suggest(active, [], never), /unreadable/i);
  stubFetch(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(suggest(active, [], never), /npm run dev/);
});

test('replay streams progress and returns a complete local candidate with the edited skill', async () => {
  const calls = stubFetch(() => lines({ done: 1 }, { done: 2 }, { answers: all('streams') }));
  const progress: number[] = [];
  const candidate = await replay(active, 'Edited skill', never, (done) => progress.push(done));
  assert.deepEqual(calls[0]!.body, { skill: 'Edited skill' });
  assert.equal(calls[0]!.url, '/__proposal/replay');
  assert.deepEqual(progress, [1, 2]);
  assert.equal(candidate.source, 'local');
  assert.equal(candidate.skill, 'Edited skill');
  assert.deepEqual(candidate.answers, all('streams'));
  assert.notEqual(candidate.id, active.id);
});

test('replay throws instead of returning a partial or invalid candidate', async () => {
  const missing = all('streams');
  delete missing[keys[0]!];
  for (const body of [
    lines({ done: 1 }, { error: 'unreadable_answer: KAFKA-1 answered "?"' }),
    lines({ done: 1 }),
    lines({ answers: missing }),
    lines({ answers: { ...all('streams'), [keys[0]!]: 'core' } }),
    lines({ answers: { ...all('streams'), 'KAFKA-1': 'streams' } }),
    json(400, { error: 'invalid_input: no.' }),
  ]) {
    stubFetch(() => body);
    await assert.rejects(replay(active, 'x', never, () => {}));
  }
});

test('stop aborts the request and never yields a candidate', async () => {
  const controller = new AbortController();
  const calls = stubFetch((call) => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"done":1}\n'));
        call.signal!.addEventListener('abort', () => c.error(call.signal!.reason));
      },
    });
    return new Response(stream, { status: 200 });
  });
  const pending = replay(active, 'x', controller.signal, () => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls[0]!.signal, controller.signal);
});

test('resume forwards a checkpoint handle and reports the new one without accepting partial answers', async () => {
  const calls = stubFetch(() => lines({ done: 45, checkpoint: 'next' }, { error: 'interrupted' }));
  const progress: unknown[] = [];
  await assert.rejects(replay(active, 'edited', never, (count, token) => progress.push([count, token]), 'prior'), /interrupted/);
  assert.deepEqual(calls[0]!.body, { skill: 'edited', resume: 'prior' });
  assert.deepEqual(progress, [[45, 'next']]);
});
