// Takeover project backend: Jira read-only (as the user), shared tests in a key-value store, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import './helpers.mjs'; // blocks network access
import { createProject } from '../src/project.mjs';

const PROJECT = { id: '100', key: 'ABC' };
const context = { extension: { project: { ...PROJECT } }, accountId: 'acct:reviewer-0001' };
const NOW = '2026-12-12T10:00:00.000Z';

const reply = (status, body = {}) => ({ status, json: async () => structuredClone(body) });
const change = (field, fromString, toString) => ({
  field: field === 'components' ? 'Component' : field,
  fieldId: field,
  fieldtype: 'jira',
  from: null,
  fromString,
  to: null,
  toString,
});
const history = (id, created, items) => ({ id, created, author: { displayName: 'SECRET-AUTHOR' }, items });

function issue(key, { summary = 'Payment loop', updated = '2026-03-04T10:00:00.000+0000', projectId = PROJECT.id, histories = [] } = {}) {
  return { body: { id: `1${key.split('-')[1]}`, key, fields: { summary, updated, project: { id: projectId, key: key.split('-')[0] }, description: 'SECRET-DESCRIPTION' } }, histories };
}

// ABC-12: created as "Pay loop", routed to Payments, renamed, then re-routed Payments -> Platform, renamed again.
const ABC12 = () =>
  issue('ABC-12', {
    summary: 'Payment loop broken',
    histories: [
      history('1', '2026-03-02T09:00:00.000+0000', [change('components', null, 'Payments')]),
      history('2', '2026-03-03T10:00:00.000+0000', [change('summary', 'Pay loop', 'Payment loop')]),
      history('3', '2026-03-03T11:00:00.000+0000', [change('components', 'Payments', null), change('components', null, 'Platform')]),
      history('4', '2026-03-04T10:00:00.000+0000', [change('summary', 'Payment loop', 'Payment loop broken')]),
    ],
  });

/** Fake GET-only Jira. `issues` maps key -> {body, histories}; `hidden` keys answer 404. */
function fakeJira({ project = { ...PROJECT, components: [{ id: '1', name: 'Payments' }, { id: '2', name: 'Platform' }] }, issues = { 'ABC-12': ABC12() }, hidden = [], respond } = {}) {
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    const custom = respond?.(path);
    if (custom) return custom;
    const url = new URL(path, 'https://jira.invalid');
    let m;
    // The caller administers the project: governance has its own suite (governance.test.mjs).
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } });
    if ((m = url.pathname.match(/^\/rest\/api\/3\/project\/([^/]+)$/))) {
      return decodeURIComponent(m[1]) === project.key ? reply(200, { id: project.id, key: project.key, name: 'SECRET-PROJECT-NAME' }) : reply(404);
    }
    if ((m = url.pathname.match(/^\/rest\/api\/3\/project\/([^/]+)\/components$/))) {
      return decodeURIComponent(m[1]) === project.key ? reply(200, project.components) : reply(404);
    }
    if ((m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/))) {
      const key = decodeURIComponent(m[1]);
      const found = issues[key];
      if (!found || hidden.includes(key)) return reply(404, { errorMessages: ['SECRET-ERROR-BODY'] });
      if (!m[2]) return reply(200, found.body);
      const startAt = Number(url.searchParams.get('startAt'));
      const size = Number(url.searchParams.get('maxResults'));
      const values = found.histories.slice(startAt, startAt + size);
      return reply(200, { startAt, maxResults: size, total: found.histories.length, isLast: startAt + values.length >= found.histories.length, values });
    }
    return reply(404);
  };
  return { request, paths };
}

/** Fake store with the `@forge/kvs`-shaped surface the module uses; query pages by `pageSize`. */
function fakeStore({ pageSize = 2, data = {} } = {}) {
  const map = new Map(Object.entries(structuredClone(data)));
  const writes = [];
  const queries = [];
  return {
    map,
    writes,
    queries,
    async get(key) {
      return structuredClone(map.get(key));
    },
    async set(key, value) {
      writes.push(key);
      map.set(key, structuredClone(value));
    },
    async query({ prefix, cursor }) {
      queries.push({ prefix, cursor });
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const results = keys.slice(start, start + pageSize).map((key) => ({ key, value: structuredClone(map.get(key)) }));
      return start + pageSize < keys.length ? { results, nextCursor: String(start + pageSize) } : { results };
    },
  };
}

function setup(options = {}) {
  const jira = fakeJira(options.jira);
  const store = fakeStore(options.store);
  const call = createProject({ request: jira.request, store, now: () => new Date(NOW) });
  return { jira, store, call };
}

const storedTest = (key, team, reason = 'Owns the payment loop', at = '2026-12-01T09:00:00.000Z') => ({ key, team, reason, at });

// ---- project and payload validation ----

test('refuses a call without a valid project context, before any request', async () => {
  const { jira, call } = setup();
  for (const bad of [undefined, {}, { extension: {} }, { extension: { project: { id: 100, key: 'ABC' } } }, { extension: { project: { id: '100', key: 'abc/../x' } } }]) {
    const out = await call({ payload: { op: 'list' }, context: bad });
    assert.equal(out.ok, false);
    assert.equal(typeof out.error, 'string');
  }
  assert.deepEqual(jira.paths, []);
});

test('refuses when Jira does not confirm the project id for that key', async () => {
  const { call, store } = setup();
  const out = await call({ payload: { op: 'list' }, context: { extension: { project: { id: '999', key: 'ABC' } } } });
  assert.equal(out.ok, false);
  assert.deepEqual(store.queries, []);

  const missing = await setup().call({ payload: { op: 'list' }, context: { extension: { project: { id: '100', key: 'ZZZ' } } } });
  assert.equal(missing.ok, false);
});

test('refuses unknown operations and malformed payloads', async () => {
  const { call } = setup();
  for (const payload of [undefined, null, 'inspect', {}, { op: 'delete', key: 'ABC-12' }, { op: 'inspect' }, { op: 'inspect', key: 12 }]) {
    const out = await call({ payload, context });
    assert.equal(out.ok, false, JSON.stringify(payload));
  }
});

test('refuses a ticket key outside the context project without asking Jira for it', async () => {
  const { jira, call } = setup();
  for (const key of ['XYZ-12', 'ABCD-12', 'abc-12', 'ABC-', 'ABC-12/changelog', '../ABC-12']) {
    const out = await call({ payload: { op: 'inspect', key }, context });
    assert.equal(out.ok, false, key);
  }
  assert.equal(jira.paths.some((p) => p.includes('/issue/')), false);
});

// ---- inspect ----

test('inspect reconstructs the title known just before the last component attribution', async () => {
  const { call, store, jira } = setup();
  const out = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  assert.equal(out.ok, true);
  const { revision, ...ticket } = out.ticket;
  assert.deepEqual(ticket, {
    key: 'ABC-12',
    title: 'Payment loop',
    at: '2026-03-03T11:00:00.000+0000',
    from: 'Payments',
    to: 'Platform',
    teams: ['Payments', 'Platform'],
  });
  assert.equal(typeof revision, 'string');
  assert.ok(revision.length > 0);
  assert.deepEqual(out.tests, []);
  assert.deepEqual(store.writes, []);
  assert.ok(jira.paths.every((p) => p.startsWith('/rest/api/3/')));
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
});

test('inspect accepts a ticket with no component history and says the date is unknown', async () => {
  const { call } = setup({ jira: { issues: { 'ABC-3': issue('ABC-3', { summary: 'Fresh ticket' }) } } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-3' }, context });
  assert.equal(out.ok, true);
  assert.equal(out.ticket.title, 'Fresh ticket');
  assert.equal(out.ticket.at, null);
  assert.equal(out.ticket.from, null);
  assert.equal(out.ticket.to, null);
  assert.deepEqual(out.ticket.teams, ['Payments', 'Platform']);
});

test('a title change recorded with the attribution counts as after it', async () => {
  const histories = [history('1', '2026-03-02T09:00:00.000+0000', [change('summary', 'Old', 'New'), change('components', null, 'Payments')])];
  const { call } = setup({ jira: { issues: { 'ABC-5': issue('ABC-5', { summary: 'New', histories }) } } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-5' }, context });
  assert.equal(out.ticket.title, 'Old');
  assert.equal(out.ticket.from, null);
  assert.equal(out.ticket.to, 'Payments');
});

test('a later component removal does not count as an attribution', async () => {
  const histories = [
    history('1', '2026-03-02T09:00:00.000+0000', [change('components', null, 'Payments')]),
    history('2', '2026-03-05T09:00:00.000+0000', [change('components', 'Payments', null)]),
  ];
  const { call } = setup({ jira: { issues: { 'ABC-6': issue('ABC-6', { histories }) } } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-6' }, context });
  assert.equal(out.ticket.at, '2026-03-02T09:00:00.000+0000');
  assert.equal(out.ticket.to, 'Payments');
});

test('inspect reads every changelog page', async () => {
  const histories = Array.from({ length: 150 }, (_, i) => history(String(i), `2026-03-02T09:00:${String(i % 60).padStart(2, '0')}.000+0000`, [change('labels', null, 'x')]));
  histories[140] = history('140', '2026-04-01T00:00:00.000+0000', [change('components', null, 'Platform')]);
  const { call, jira } = setup({ jira: { issues: { 'ABC-7': issue('ABC-7', { histories }) } } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-7' }, context });
  assert.equal(out.ok, true);
  assert.equal(out.ticket.to, 'Platform');
  assert.equal(jira.paths.filter((p) => p.includes('/changelog')).length, 2);
});

test('inspect fails instead of returning a partial changelog', async () => {
  const { call } = setup({
    jira: {
      respond: (path) => (path.includes('/changelog') ? reply(200, { startAt: 0, maxResults: 100, total: 5, isLast: true, values: [] }) : undefined),
    },
  });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  assert.equal(out.ok, false);
});

test('a restricted ticket gives the same answer as a missing one, with no Jira body', async () => {
  const hidden = await setup({ jira: { hidden: ['ABC-12'] } }).call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  const missing = await setup().call({ payload: { op: 'inspect', key: 'ABC-404' }, context });
  assert.equal(hidden.ok, false);
  assert.deepEqual(hidden, missing);
  assert.doesNotMatch(JSON.stringify(hidden), /SECRET|Payment/);
});

test('a ticket whose Jira project differs from the context is refused', async () => {
  const { call } = setup({ jira: { issues: { 'ABC-8': issue('ABC-8', { projectId: '555' }) } } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-8' }, context });
  assert.equal(out.ok, false);
});

test('a Jira failure surfaces as a short error, never as a throw', async () => {
  const { call } = setup({ jira: { respond: (path) => (path.includes('/issue/') ? reply(500, { trace: 'SECRET-TRACE' }) : undefined) } });
  const out = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  assert.equal(out.ok, false);
  assert.doesNotMatch(out.error, /SECRET/);

  const throwing = createProject({ request: async () => { throw new Error('SECRET-NETWORK'); }, store: fakeStore() });
  const thrown = await throwing({ payload: { op: 'list' }, context });
  assert.equal(thrown.ok, false);
  assert.doesNotMatch(thrown.error, /SECRET/);
});

// ---- save ----

test('save stores a shared test per project and ticket, then returns it', async () => {
  const { call, store } = setup();
  const { ticket } = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  const out = await call({ payload: { op: 'save', key: 'ABC-12', team: 'Payments', reason: '  Owns the payment loop  ', revision: ticket.revision }, context });
  assert.equal(out.ok, true);
  const actor = out.tests[0].actor;
  assert.match(actor, /^Member [0-9a-f]{6}$/);
  assert.deepEqual(out.tests, [{ key: 'ABC-12', team: 'Payments', reason: 'Owns the payment loop', at: NOW, actor }]);
  // The test and its audit line, nothing else.
  assert.equal(store.writes.length, 2);
  assert.equal(store.writes[0], 'test:100:ABC-12');
  assert.match(store.writes[1], /^audit:100:2026-12-12T10:00:00\.000Z:/);
  assert.deepEqual(store.map.get('test:100:ABC-12'), { key: 'ABC-12', team: 'Payments', reason: 'Owns the payment loop', at: NOW, actor });
  assert.notEqual(out.ticket.revision, ticket.revision, 'saving changes the revision');

  const again = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  assert.deepEqual(again.tests, out.tests);
  assert.equal(again.ticket.revision, out.ticket.revision);
});

test('save refuses a stale revision without writing', async () => {
  const { call, store } = setup();
  const { ticket } = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  // Someone else saves first.
  await call({ payload: { op: 'save', key: 'ABC-12', team: 'Platform', reason: 'Other reviewer', revision: ticket.revision }, context });
  const written = store.writes.length;
  const out = await call({ payload: { op: 'save', key: 'ABC-12', team: 'Payments', reason: 'Mine', revision: ticket.revision }, context });
  assert.equal(out.ok, false);
  assert.equal(store.writes.length, written);
  assert.equal(store.map.get('test:100:ABC-12').team, 'Platform');

  const forged = await call({ payload: { op: 'save', key: 'ABC-12', team: 'Payments', reason: 'Mine', revision: 'anything' }, context });
  assert.equal(forged.ok, false);
});

test('save refuses when the ticket changed in Jira since it was inspected', async () => {
  let updated = '2026-03-04T10:00:00.000+0000';
  const { call, store } = setup({
    jira: {
      respond: (path) => (path === '/rest/api/3/issue/ABC-12?fields=summary,updated,project' ? reply(200, { ...ABC12().body, fields: { ...ABC12().body.fields, updated } }) : undefined),
    },
  });
  const { ticket } = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  updated = '2026-12-11T10:00:00.000+0000';
  const out = await call({ payload: { op: 'save', key: 'ABC-12', team: 'Payments', reason: 'r', revision: ticket.revision }, context });
  assert.equal(out.ok, false);
  assert.deepEqual(store.writes, []);
});

test('save only accepts a component of the project and a bounded reason', async () => {
  const { call, store } = setup();
  const { ticket } = await call({ payload: { op: 'inspect', key: 'ABC-12' }, context });
  const base = { op: 'save', key: 'ABC-12', revision: ticket.revision };
  for (const extra of [
    { team: 'Marketing', reason: 'r' },
    { team: '', reason: 'r' },
    { team: 7, reason: 'r' },
    { team: 'Payments', reason: '' },
    { team: 'Payments', reason: '   ' },
    { team: 'Payments', reason: 'x'.repeat(1001) },
    { team: 'Payments' },
    { team: 'Payments', reason: 'r', revision: 42 },
  ]) {
    const out = await call({ payload: { ...base, ...extra }, context });
    assert.equal(out.ok, false, JSON.stringify(extra));
  }
  assert.deepEqual(store.writes, []);
  assert.equal((await call({ payload: { ...base, team: 'Payments', reason: 'x'.repeat(1000) }, context })).ok, true);
});

test('save on a restricted ticket writes nothing', async () => {
  const { call, store } = setup({ jira: { hidden: ['ABC-12'] } });
  const out = await call({ payload: { op: 'save', key: 'ABC-12', team: 'Payments', reason: 'r', revision: 'x' }, context });
  assert.equal(out.ok, false);
  assert.deepEqual(store.writes, []);
});

// ---- list ----

test('list returns only the tests of this project whose tickets the user can still see', async () => {
  const { call, store } = setup({
    store: {
      data: {
        'test:100:ABC-12': storedTest('ABC-12', 'Payments', 'a', '2026-12-01T09:00:00.000Z'),
        'test:100:ABC-13': storedTest('ABC-13', 'Platform', 'SECRET-REASON-OF-HIDDEN', '2026-12-02T09:00:00.000Z'),
        'test:100:ABC-14': storedTest('ABC-14', 'Platform', 'moved away', '2026-12-03T09:00:00.000Z'),
        'test:100:ABC-15': storedTest('ABC-15', 'Platform', 'c', '2026-12-04T09:00:00.000Z'),
        'test:200:XYZ-1': storedTest('XYZ-1', 'Other', 'other project'),
      },
    },
    jira: {
      issues: { 'ABC-12': ABC12(), 'ABC-13': issue('ABC-13'), 'ABC-14': issue('ABC-14', { projectId: '200' }), 'ABC-15': issue('ABC-15') },
      hidden: ['ABC-13'],
    },
  });
  const out = await call({ payload: { op: 'list' }, context });
  assert.equal(out.ok, true);
  assert.deepEqual(out.tests, [storedTest('ABC-15', 'Platform', 'c', '2026-12-04T09:00:00.000Z'), storedTest('ABC-12', 'Payments', 'a', '2026-12-01T09:00:00.000Z')]);
  assert.ok(store.queries.every((q) => q.prefix === 'test:100:'));
  assert.ok(store.queries.length >= 2, 'follows the store cursor');
  assert.doesNotMatch(JSON.stringify(out), /SECRET|other project|moved away/);
});

test('list fails closed when Jira cannot confirm access for a reason other than denial', async () => {
  const { call } = setup({
    store: { data: { 'test:100:ABC-12': storedTest('ABC-12', 'Payments') } },
    jira: { respond: (path) => (path.startsWith('/rest/api/3/issue/') ? reply(503) : undefined) },
  });
  const out = await call({ payload: { op: 'list' }, context });
  assert.equal(out.ok, false);
  assert.equal(out.tests, undefined);
});

test('list ignores malformed store entries', async () => {
  const { call } = setup({
    store: { data: { 'test:100:ABC-12': storedTest('ABC-12', 'Payments'), 'test:100:ABC-99': { key: 'ABC-99' }, 'test:100:XYZ-1': storedTest('XYZ-1', 'Payments') } },
  });
  const out = await call({ payload: { op: 'list' }, context });
  assert.deepEqual(out.tests, [storedTest('ABC-12', 'Payments')]);
});

test('list on an empty project returns no tests', async () => {
  const out = await setup().call({ payload: { op: 'list' }, context });
  assert.deepEqual(out, { ok: true, tests: [], canManage: true });
});

// ---- check ----

test('check compares a team with the stored test: pass, blocked, untested', async () => {
  const data = { 'test:100:ABC-12': storedTest('ABC-12', 'Payments') };
  const { call } = setup({ store: { data }, jira: { issues: { 'ABC-12': ABC12(), 'ABC-3': issue('ABC-3') } } });
  const pass = await call({ payload: { op: 'check', key: 'ABC-12', team: 'Payments' }, context });
  assert.deepEqual(pass, { ok: true, verdict: 'pass', tests: [storedTest('ABC-12', 'Payments')] });
  const blocked = await call({ payload: { op: 'check', key: 'ABC-12', team: 'Platform' }, context });
  assert.deepEqual(blocked, { ok: true, verdict: 'blocked', tests: [storedTest('ABC-12', 'Payments')] });
  const untested = await call({ payload: { op: 'check', key: 'ABC-3', team: 'Platform' }, context });
  assert.deepEqual(untested, { ok: true, verdict: 'untested', tests: [] });
  assert.equal((await call({ payload: { op: 'check', key: 'ABC-12' }, context })).ok, false);
});

test('check on a restricted ticket reveals neither verdict nor stored test', async () => {
  const { call } = setup({ store: { data: { 'test:100:ABC-12': storedTest('ABC-12', 'Payments', 'SECRET-REASON') } }, jira: { hidden: ['ABC-12'] } });
  const out = await call({ payload: { op: 'check', key: 'ABC-12', team: 'Payments' }, context });
  assert.equal(out.ok, false);
  assert.equal(out.verdict, undefined);
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
});

// ---- static guarantees ----

test('the module never calls a model and only issues GETs', async () => {
  const source = await readFile(new URL('../src/project.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@forge\/llm|\bchat\b|fetch\(|method:/);
});

test('graph context uses only the verified issue id and server cloud, never on a hidden ticket', async () => {
  const calls = [];
  const ctx = {...context, cloudId:'server-cloud'};
  const graph = async input => {calls.push(input);return {ok:true, goals:[]};};
  const make = hidden => createProject({request:fakeJira({hidden}).request,store:fakeStore(),graph});
  const payload = {op:'inspect',key:'ABC-12',issueId:'forged',cloudId:'forged'};
  const visible = await make([])({payload,context:ctx});
  assert.equal(visible.graph.ok,true);
  assert.equal((await make(['ABC-12'])({payload,context:ctx})).ok,false);
  assert.deepEqual(calls,[{cloudId:'server-cloud',issueId:'112'}]);
});
