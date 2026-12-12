import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runReplay, RunReplayError } from '../src/run-replay.mjs';
import {
  CURRENT_PRIORITY, FUTURE_STATUS, OLD_PRIORITY, OLD_SUMMARY, SECRETS, SUMMARY,
  fakeChat, fakeJira, reply, timeline,
} from './helpers.mjs';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const SKILLS = ['Skill A: route by severity', 'Skill B: route by component'];
const CUTOFF = '2026-03-03T11:00:00Z'; // the very instant priority became High

const valid = (overrides = {}) => ({ issueKey: 'SYN-7', cutoff: CUTOFF, skills: SKILLS, ...overrides });

function deps(overrides = {}) {
  const jira = fakeJira(overrides.jira);
  const llm = fakeChat(overrides.answer);
  // Billed runs allowed here: the refusal has its own tests below.
  return { jira, llm, deps: { requestJira: jira.requestJira, chat: llm.chat, now: () => NOW, allowBilled: true, ...overrides.deps } };
}

async function refusedWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof RunReplayError, `expected RunReplayError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, error.message);
    assert.ok(error.message.startsWith(`${code}: `), 'message carries its code for the UI');
    return true;
  });
}

const promptText = (prompts) => JSON.stringify(prompts);

test('returns the masked input and one decision per skill, in skill order', async () => {
  const { deps: d, llm } = deps({
    // The second skill answers first: order must still follow the request.
    answer: async (prompt, i) => {
      if (i === 0) await new Promise((resolve) => setTimeout(resolve, 20));
      return `answer ${i}`;
    },
  });

  const result = await runReplay(valid(), d);

  assert.deepEqual(result, {
    input: { asOf: '2026-03-03T11:00:00.000Z', summary: SUMMARY, issueType: 'Bug', status: 'Open' },
    decisions: ['answer 0', 'answer 1'],
  });
  assert.deepEqual(llm.prompts.map((p) => p.messages[0]), SKILLS.map((content) => ({ role: 'system', content })));
});

test('the model never sees priority, identifiers, anything after the cutoff or unlisted fields', async () => {
  const { deps: d, llm, jira } = deps();
  const result = await runReplay(valid(), d);

  const seen = promptText(llm.prompts) + JSON.stringify(result);
  for (const hidden of [
    CURRENT_PRIORITY, OLD_PRIORITY, 'priority', 'Priority', // priority, including at the instant of the change
    'SYN-7', '10007', '"id"', // issue key and every id
    FUTURE_STATUS, // status set after the cutoff
    OLD_SUMMARY, // summary before its change (replay keeps the value at the cutoff only)
    '2026-03-04', // dates of later changes
    ...SECRETS,
  ]) {
    assert.ok(!seen.includes(hidden), `leaked ${JSON.stringify(hidden)}`);
  }
  assert.ok(jira.paths.every((p) => p.startsWith('/rest/api/3/issue/SYN-7')), 'only the requested issue is read');
});

test('a cutoff before the summary change shows the old summary, and nothing later', async () => {
  const { deps: d } = deps();
  const { input } = await runReplay(valid({ cutoff: '2026-03-03T09:59:59Z' }), d);
  assert.equal(input.summary, OLD_SUMMARY);
  assert.equal(input.status, 'Open');
});

test('prompts carry the skill verbatim as system message and set no sampling parameters', async () => {
  const { deps: d, llm } = deps({ deps: { model: 'claude-sonnet-5-5' } });
  await runReplay(valid(), d);
  for (const prompt of llm.prompts) {
    assert.equal(prompt.model, 'claude-sonnet-5-5');
    assert.equal(prompt.messages.length, 2);
    assert.equal(prompt.messages[1].role, 'user');
    assert.ok(Number.isInteger(prompt.max_completion_tokens) && prompt.max_completion_tokens > 0);
    assert.ok(!('temperature' in prompt) && !('top_p' in prompt), 'not supported by the newest models');
    assert.ok(!('tools' in prompt));
  }
});

test('text parts are accepted and joined', async () => {
  const { deps: d } = deps({
    answer: () => ({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: [{ type: 'text', text: 'Route to ' }, { type: 'text', text: 'Payments' }] } }],
    }),
  });
  assert.deepEqual((await runReplay(valid(), d)).decisions, ['Route to Payments', 'Route to Payments']);
});

test('malformed requests are refused before any Jira or model call', async () => {
  const bad = [
    null, 'SYN-7', [], 42,
    {},
    valid({ extra: 1 }),
    valid({ issueKey: 'syn-7' }), valid({ issueKey: 'SYN-0' }), valid({ issueKey: '10007' }), valid({ issueKey: 'SYN-7/../x' }),
    valid({ issueKey: 7 }), valid({ issueKey: undefined }),
    valid({ cutoff: 'yesterday' }), valid({ cutoff: '2026-03-03T11:00:00' }), valid({ cutoff: '2026-02-30T11:00:00Z' }), valid({ cutoff: 5 }),
    valid({ skills: 'a' }), valid({ skills: [] }), valid({ skills: ['a'] }), valid({ skills: ['a', 'b', 'c'] }),
    valid({ skills: ['a', 7] }), valid({ skills: ['a', '   '] }), valid({ skills: ['a', ''] }), valid({ skills: ['a', 'x'.repeat(10_001)] }),
  ];
  for (const payload of bad) {
    const { deps: d, jira, llm } = deps();
    await refusedWith(runReplay(payload, d), 'invalid_input');
    assert.equal(jira.paths.length + llm.prompts.length, 0, `called a service for ${JSON.stringify(payload)}`);
  }
});

test('a cutoff in the future is refused; a skill of exactly 10 000 characters is accepted', async () => {
  const { deps: d, jira } = deps();
  await refusedWith(runReplay(valid({ cutoff: '2026-12-09T12:00:01Z' }), d), 'cutoff_in_future');
  assert.equal(jira.paths.length, 0);
  const ok = deps();
  await runReplay(valid({ skills: ['x'.repeat(10_000), 'y'] }), ok.deps);
});

test('Jira denial and hidden issues stop the run: no model call, no result', async () => {
  for (const [status, code] of [[401, 'permission_denied'], [403, 'permission_denied'], [404, 'not_found'], [500, 'request_failed']]) {
    const { deps: d, llm } = deps({ jira: { respond: () => reply(status) } });
    await refusedWith(runReplay(valid(), d), code);
    assert.equal(llm.prompts.length, 0);
  }
});

test('a request that throws inside Forge (e.g. consent not granted) is a request_failed, not a crash', async () => {
  const llm = fakeChat();
  await refusedWith(
    runReplay(valid(), { requestJira: async () => { throw new Error('Forge: user has not granted access'); }, chat: llm.chat, now: () => NOW, allowBilled: true }),
    'request_failed',
  );
  assert.equal(llm.prompts.length, 0);
});

test('a history that cannot be proven complete and consistent is refused, never guessed', async () => {
  const broken = timeline();
  broken[2].items[0].to = '5'; // the status chain no longer ends on the issue's current status
  broken[2].items[0].toString = 'Done';
  const { deps: d, llm } = deps({ jira: { histories: broken } });
  await refusedWith(runReplay(valid(), d), 'inconsistent_chain');
  assert.equal(llm.prompts.length, 0);

  const sameInstant = timeline();
  sameInstant[2].created = sameInstant[1].created;
  sameInstant[2].items = [{ ...sameInstant[1].items[0], from: '2', fromString: CURRENT_PRIORITY, to: '1', toString: 'Highest' }];
  await refusedWith(runReplay(valid(), deps({ jira: { histories: sameInstant } }).deps), 'ambiguous_order');

  await refusedWith(runReplay(valid({ cutoff: '2026-03-01T00:00:00Z' }), deps().deps), 'cutoff_before_creation');
});

test('model failures surface as coded errors without leaking ticket data or provider text', async () => {
  const cases = [
    [() => { throw Object.assign(new Error(`rate limit for ${SUMMARY}`), { status: 429 }); }, 'llm_rate_limited'],
    [() => { throw Object.assign(new Error(`bad gateway ${SUMMARY}`), { status: 502 }); }, 'llm_failed'],
    [() => { throw new Error(`weird ${SUMMARY}`); }, 'llm_failed'],
    [() => ({ choices: [] }), 'llm_invalid_response'],
    [() => ({ nope: true }), 'llm_invalid_response'],
    [() => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '   ' } }] }), 'llm_invalid_response'],
    [() => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 42 } }] }), 'llm_invalid_response'],
    [() => ({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'cut off mid-' } }] }), 'llm_truncated'],
    [() => ({ choices: [{ finish_reason: 'max_tokens', message: { role: 'assistant', content: 'cut off mid-' } }] }), 'llm_truncated'],
  ];
  for (const [answer, code] of cases) {
    const { deps: d } = deps({ answer });
    await assert.rejects(runReplay(valid(), d), (error) => {
      assert.equal(error.code, code);
      assert.ok(!error.message.includes(SUMMARY) && !error.message.includes('weird'), error.message);
      return true;
    });
  }
});

test('if one skill fails the whole run fails: no partial or invented decision', async () => {
  const { deps: d } = deps({ answer: (_prompt, i) => { if (i === 1) throw new Error('boom'); return 'fine'; } });
  await refusedWith(runReplay(valid(), d), 'llm_failed');
});

test('an unexpected internal fault is reported generically', async () => {
  const { deps: d } = deps({ deps: { now: () => { throw new Error('secret internal detail'); } } });
  await assert.rejects(runReplay(valid(), d), (error) => {
    assert.equal(error.code, 'internal_error');
    assert.ok(!error.message.includes('secret internal detail'));
    return true;
  });
});

test('error messages stay short enough for Forge to pass them through', async () => {
  const { deps: d } = deps({ jira: { respond: () => reply(403) } });
  await assert.rejects(runReplay(valid(), d), (error) => error.message.length <= 300);
});

test('0 € by default: a valid request is refused with billing_disabled before any Jira read or model call', async () => {
  for (const allowBilled of [undefined, false, 'true', 1]) {
    const { deps: d, jira, llm } = deps({ deps: { allowBilled } });
    await refusedWith(runReplay(valid(), d), 'billing_disabled');
    assert.equal(llm.prompts.length, 0, `model called with allowBilled=${String(allowBilled)}`);
    assert.equal(jira.paths.length, 0, `Jira read with allowBilled=${String(allowBilled)}`);
  }
});

test('a malformed request is still reported as invalid_input when billing is off', async () => {
  const { deps: d, llm } = deps({ deps: { allowBilled: false } });
  await refusedWith(runReplay(valid({ skills: [] }), d), 'invalid_input');
  assert.equal(llm.prompts.length, 0);
});

test('with billed runs explicitly allowed, the same request reaches the model, twice', async () => {
  const { deps: d, llm } = deps({ deps: { allowBilled: true } });
  const result = await runReplay(valid(), d);
  assert.equal(llm.prompts.length, 2);
  assert.equal(result.decisions.length, 2);
});
