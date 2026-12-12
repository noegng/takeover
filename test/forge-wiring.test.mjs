import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createForgeDeps } from '../src/forge-adapter.mjs';
import { createResolver, RESOLVER_FUNCTION_KEY } from '../src/resolver.mjs';
import { RunReplayError } from '../src/run-replay.mjs';
import { fakeChat, fakeJira } from './helpers.mjs';

/** A stand-in for `@forge/api` that records which identity made each call. */
function fakeApi() {
  const calls = [];
  const response = { status: 200, json: async () => ({}) };
  const as = (identity) => ({ requestJira: async (route, options) => { calls.push({ identity, route, options }); return response; } });
  return {
    calls,
    api: { asUser: () => as('user'), asApp: () => as('app') },
    assumeTrustedRoute: (value) => ({ trusted: value }),
  };
}

test('every Jira read runs as the current user, never as the app', async () => {
  const fake = fakeApi();
  const { requestJira } = createForgeDeps({ ...fake, chat: async () => ({}) });
  await requestJira('/rest/api/3/issue/SYN-7?fields=summary,priority');
  await requestJira('/rest/api/3/issue/SYN-7/changelog?startAt=0&maxResults=100');
  assert.deepEqual(fake.calls.map((c) => c.identity), ['user', 'user']);
  assert.deepEqual(fake.calls[0].route, { trusted: '/rest/api/3/issue/SYN-7?fields=summary,priority' });
  assert.deepEqual(fake.calls[0].options, { headers: { Accept: 'application/json' } });
});

test('only issue and changelog reads are allowed; anything else is refused before a request is made', async () => {
  const fake = fakeApi();
  const { requestJira } = createForgeDeps({ ...fake, chat: async () => ({}) });
  for (const path of [
    '/rest/api/3/myself', '/rest/api/2/issue/SYN-7', '/rest/api/3/issue/SYN-7/comment', '/rest/api/3/issue/../../x',
    '/rest/api/3/issue/SYN-7?fields=summary&jql=x y', 'https://evil.example/rest/api/3/issue/SYN-7', '', null,
  ]) {
    await assert.rejects(requestJira(path), /refusing Jira path/, String(path));
  }
  assert.equal(fake.calls.length, 0);
});

test('billed runs are allowed only by SKILL_REPLAY_ALLOW_BILLED=true in the deployment environment', () => {
  const allowed = (env) => createForgeDeps({ ...fakeApi(), chat: async () => ({}), env }).allowBilled;
  assert.equal(allowed({ SKILL_REPLAY_ALLOW_BILLED: 'true' }), true);
  for (const env of [{}, undefined, { SKILL_REPLAY_ALLOW_BILLED: 'TRUE' }, { SKILL_REPLAY_ALLOW_BILLED: '1' }, { SKILL_REPLAY_ALLOW_BILLED: 'yes' }, { SKILL_REPLAY_ALLOW_BILLED: ' true' }]) {
    assert.equal(allowed(env), false, JSON.stringify(env));
  }
});

test('the resolver, wired with the default environment, refuses a valid request before calling the model', async () => {
  const defined = new Map();
  class FakeResolver {
    define(key, fn) { defined.set(key, fn); return this; }
    getDefinitions() { return 'HANDLER'; }
  }
  const llm = fakeChat();
  const forge = createForgeDeps({ ...fakeApi(), chat: llm.chat, env: {} });
  createResolver(FakeResolver, { ...forge, now: () => Date.parse('2026-12-09T00:00:00Z') });
  const payload = { issueKey: 'SYN-7', cutoff: '2026-03-03T11:00:00Z', skills: ['a', 'b'] };
  await assert.rejects(defined.get('runReplay')({ payload, context: {} }), (error) => error.code === 'billing_disabled');
  assert.equal(llm.prompts.length, 0);
});

test('the model client is the injected Forge chat, untouched', () => {
  const chat = async () => ({});
  assert.equal(createForgeDeps({ ...fakeApi(), chat }).chat, chat);
});

test('the resolver defines exactly one function, runReplay, backed by runReplay', async () => {
  const defined = new Map();
  class FakeResolver {
    define(key, fn) { defined.set(key, fn); return this; }
    getDefinitions() { return 'HANDLER'; }
  }
  const jira = fakeJira();
  const llm = fakeChat();
  const handler = createResolver(FakeResolver, { requestJira: jira.requestJira, chat: llm.chat, now: () => Date.parse('2026-12-09T00:00:00Z'), allowBilled: true });

  assert.equal(handler, 'HANDLER');
  assert.equal(RESOLVER_FUNCTION_KEY, 'runReplay');
  assert.deepEqual([...defined.keys()], ['runReplay']);

  const payload = { issueKey: 'SYN-7', cutoff: '2026-03-03T11:00:00Z', skills: ['a', 'b'] };
  const result = await defined.get('runReplay')({ payload, context: { accountId: 'ignored' } });
  assert.deepEqual(Object.keys(result), ['input', 'decisions']);
  assert.equal(result.decisions.length, 2);

  await assert.rejects(defined.get('runReplay')({ payload: { ...payload, skills: [] }, context: {} }), RunReplayError);
});

test('project handler receives the server context, separate from the billed lab', async () => {
  const handlers = new Map();
  class Resolver {
    define(name, fn) { handlers.set(name,fn); }
    getDefinitions() { return handlers; }
  }
  const input = { payload:{op:'list'},context:{extension:{project:{key:'APP'}}} };
  const registry = createResolver(Resolver, {}, async req => req);
  assert.deepEqual(await registry.get('project')(input), input);
  assert.equal(registry.size, 2);
});

test('project context and components are read with the caller permissions', async () => {
  const fake = fakeApi();
  const {requestJira} = createForgeDeps({...fake,chat:async()=>({})});
  for (const path of ['APP', 'APP/components']) await requestJira('/rest/api/3/project/'+path);
  for (const path of ['APP/roles','APP?expand=all','APP/../ABC','APP/components/42']) {
    await assert.rejects(requestJira('/rest/api/3/project/'+path),/refusing/);
  }
  assert.deepEqual(fake.calls.map(c=>c.identity),['user','user']);
});

test('the admin check is one exact mypermissions query as the caller, nothing broader', async () => {
  const fake = fakeApi();
  const {requestJira} = createForgeDeps({...fake,chat:async()=>({})});
  await requestJira('/rest/api/3/mypermissions?projectId=10000&permissions=ADMINISTER_PROJECTS');
  for (const path of [
    '/rest/api/3/mypermissions',
    '/rest/api/3/mypermissions?permissions=ADMINISTER_PROJECTS',
    '/rest/api/3/mypermissions?projectId=SHOP&permissions=ADMINISTER_PROJECTS',
    '/rest/api/3/mypermissions?projectId=10000&permissions=ADMINISTER_PROJECTS,ADMINISTER',
    '/rest/api/3/mypermissions?projectId=10000&permissions=ADMINISTER_PROJECTS&issueKey=SHOP-1',
  ]) await assert.rejects(requestJira(path), /refusing/, path);
  assert.deepEqual(fake.calls.map(c=>c.identity),['user']);
});
