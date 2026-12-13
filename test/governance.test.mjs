// Governance of shared routing: who may decide, pause, retire or replace, and the trace each change leaves.
// Offline: a fake Jira whose ADMINISTER_PROJECTS answer can change per call, and one store shared by every call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks network access
import { createProject } from '../src/project.mjs';

const PROJECT = { id: '100', key: 'ABC' };
const ADMIN = 'acct:admin-0001';
const MEMBER = 'acct:member-0002';
const ctx = (accountId) => ({ extension: { project: { ...PROJECT } }, ...(accountId === undefined ? {} : { accountId }) });
const reply = (status, body = {}) => ({ status, json: async () => structuredClone(body) });
const ADMIN_PATH = '/rest/api/3/mypermissions?projectId=100&permissions=ADMINISTER_PROJECTS';

function routed(key, summary, team, updated) {
  const created = '2026-03-01T09:00:00.000+0000';
  return {
    body: { id: `1${key.split('-')[1]}`, key, fields: { summary, created, updated, project: { id: PROJECT.id, key: 'ABC' }, components: [{ id: '1', name: team }] } },
    histories: [{ created: '2026-03-02T09:00:00.000+0000', items: [{ field: 'Component', fieldId: 'components', fieldtype: 'jira', fromString: null, toString: team }] }],
  };
}

/** `admins` holds the account ids Jira answers ADMINISTER_PROJECTS for; `permissions` can override the raw answer. */
function site() {
  const issues = {
    'ABC-1': routed('ABC-1', 'Ledger sync drops refunds', 'Payments', '2026-03-09T00:00:00.000+0000'),
    'ABC-2': routed('ABC-2', 'Card payment declined', 'Payments', '2026-03-08T00:00:00.000+0000'),
    'ABC-8': routed('ABC-8', 'SECRET-TITLE restricted', 'Payments', '2026-03-07T00:00:00.000+0000'),
  };
  const state = { admins: new Set([ADMIN]), hidden: new Set(['ABC-8']), caller: null, permissions: null };
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    const url = new URL(path, 'https://jira.invalid');
    if (url.pathname === '/rest/api/3/mypermissions') {
      assert.equal(path, ADMIN_PATH);
      if (state.permissions) return state.permissions();
      return reply(200, { permissions: { ADMINISTER_PROJECTS: { key: 'ADMINISTER_PROJECTS', havePermission: state.admins.has(state.caller) } } });
    }
    if (url.pathname === '/rest/api/3/project/ABC') return reply(200, { id: PROJECT.id, key: 'ABC' });
    if (url.pathname === '/rest/api/3/project/ABC/components') return reply(200, ['Payments', 'Ledger'].map((name, id) => ({ id: String(id), name })));
    const visible = (key) => issues[key] && !state.hidden.has(key);
    if (url.pathname === '/rest/api/3/search/jql') return reply(200, { issues: Object.keys(issues).filter(visible).map((k) => issues[k].body), isLast: true });
    const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
    if (!m || !visible(m[1])) return reply(404, { errorMessages: ['SECRET-ERROR'] });
    if (!m[2]) return reply(200, issues[m[1]].body);
    const h = issues[m[1]].histories;
    return reply(200, { startAt: 0, maxResults: 100, total: h.length, isLast: true, values: h });
  };
  return { state, request, paths };
}

function memoryStore(initial = {}) {
  const map = new Map(Object.entries(structuredClone(initial)));
  return {
    map,
    async get(key) { return structuredClone(map.get(key)); },
    async set(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { map.delete(key); },
    async query({ prefix }) {
      return { results: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, value: structuredClone(map.get(key)) })) };
    },
  };
}

const SECRET_KEY = 'SECRET-PSEUDONYM-KEY';

function setup(initial) {
  const jira = site();
  const keyRequests = [];
  const pseudonymKey = async (projectId) => { keyRequests.push(projectId); return `${SECRET_KEY}-${projectId}`; };
  const store = memoryStore(initial);
  let clock = Date.parse('2026-12-12T10:00:00.000Z');
  const now = () => new Date((clock += 1000));
  const as = (accountId) => (payload) => {
    jira.state.caller = accountId ?? null;
    return createProject({ request: jira.request, store, now, pseudonymKey })({ payload, context: ctx(accountId) });
  };
  return { jira, store, keyRequests, admin: as(ADMIN), member: as(MEMBER), anonymous: as(undefined), as };
}

const LEDGER_SYNC = { term: 'ledger sync', team: 'Ledger' };
const OLD_TEST = { key: 'ABC-1', team: 'Ledger', reason: 'Owns sync', at: '2026-12-01T00:00:00.000Z' };
const stringify = (value) => JSON.stringify(value);

async function approve(call, rule = LEDGER_SYNC) {
  const { revision } = await call({ op: 'simulate', rule });
  return call({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision });
}

// ---- who may manage ----

test('routing and inspect tell whether the caller can manage, re-checked as that user on each call', async () => {
  const { admin, member, anonymous, jira } = setup();
  assert.equal((await admin({ op: 'routing' })).canManage, true);
  assert.equal((await member({ op: 'routing' })).canManage, false);
  assert.equal((await anonymous({ op: 'routing' })).canManage, false, 'no reliable account: nothing to attribute a change to');
  assert.equal((await admin({ op: 'inspect', key: 'ABC-1' })).canManage, true);
  assert.equal((await member({ op: 'inspect', key: 'ABC-1' })).canManage, false);
  jira.state.admins.delete(ADMIN);
  assert.equal((await admin({ op: 'routing' })).canManage, false, 'a revoked admin loses it at once');
});

test('an unclear permission answer fails closed: no management, no error for reading', async () => {
  const { admin, jira } = setup();
  const answers = [
    () => reply(500),
    () => reply(403),
    () => reply(200, {}),
    () => reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: 'true' } } }),
    () => reply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true } } }),
    () => { throw new Error('network'); },
    () => ({ status: 200, json: async () => { throw new Error('bad json'); } }),
  ];
  for (const answer of answers) {
    jira.state.permissions = answer;
    const out = await admin({ op: 'routing' });
    assert.equal(out.ok, true);
    assert.equal(out.canManage, false);
    const { revision } = await admin({ op: 'simulate', rule: LEDGER_SYNC });
    const decided = await admin({ op: 'decide', rule: LEDGER_SYNC, choice: 'reject', reason: '', revision });
    assert.equal(decided.ok, false);
  }
});

test('only a project admin can decide or pause; a contributor can still read, measure and simulate', async () => {
  const { admin, member, store } = setup();
  const measured = await member({ op: 'simulate', rule: LEDGER_SYNC });
  assert.equal(measured.ok, true);
  for (const choice of ['approve', 'reject']) {
    const out = await member({ op: 'decide', rule: LEDGER_SYNC, choice, reason: 'x', revision: measured.revision });
    assert.deepEqual(out, { ok: false, error: 'Only a project administrator can approve or reject a rule.' });
  }
  assert.equal([...store.map.keys()].some((k) => k.startsWith('decision:') || k.startsWith('rule:')), false);
  const approved = await approve(admin);
  assert.equal(approved.ok, true);
  const id = approved.activeRules[0].id;
  assert.deepEqual(await member({ op: 'pauseRule', id }), { ok: false, error: 'Only a project administrator can pause a rule.' });
  assert.equal((await member({ op: 'suggest', title: 'Ledger sync stalls' })).team, 'Ledger');
  assert.equal((await member({ op: 'check', key: 'ABC-2', team: 'Payments' })).ok, true);
  assert.equal((await admin({ op: 'pauseRule', id })).ok, true);
});

test('writes need a reliable account from the context; a payload cannot name the author', async () => {
  const { anonymous, as, admin, store } = setup();
  const { ticket: { revision } } = await admin({ op: 'inspect', key: 'ABC-2' });
  for (const bad of [anonymous, as(''), as(42), as('x'.repeat(200)), as('a/b')]) {
    const out = await bad({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision, actor: 'Member 000000', accountId: ADMIN });
    assert.deepEqual(out, { ok: false, error: 'Takeover could not confirm who you are. Reload the page.' });
  }
  assert.equal(await store.get('test:100:ABC-2'), undefined);
});

// ---- tests: contributors create, admins replace and retire ----

test('a contributor creates a test on a visible ticket; replacing an existing test needs an admin', async () => {
  const { admin, member, store } = setup();
  let { ticket: { revision } } = await member({ op: 'inspect', key: 'ABC-2' });
  const saved = await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'Ledger owns it', revision });
  assert.equal(saved.ok, true);
  assert.equal(saved.canManage, false);
  const author = saved.tests[0].actor;
  assert.match(author, /^Member [0-9a-f]{6}$/);
  assert.equal(stringify(await store.get('test:100:ABC-2')).includes(MEMBER), false, 'never the raw account id');
  ({ revision } = saved.ticket);
  const replaced = await member({ op: 'save', key: 'ABC-2', team: 'Payments', reason: 'Back', revision });
  assert.deepEqual(replaced, { ok: false, error: 'A shared test already protects this ticket. Only a project administrator can replace it.' });
  assert.equal((await store.get('test:100:ABC-2')).team, 'Ledger');
  const byAdmin = await admin({ op: 'save', key: 'ABC-2', team: 'Payments', reason: 'Back', revision });
  assert.equal(byAdmin.ok, true);
  assert.notEqual(byAdmin.tests[0].actor, author);
  assert.equal(byAdmin.canManage, true);
});

test('the pseudonym is stable for a person within a project and differs across projects', async () => {
  const { member } = setup();
  const first = await member({ op: 'inspect', key: 'ABC-2' });
  const a = (await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision: first.ticket.revision })).tests[0].actor;
  const { store, member: again } = setup();
  const b = (await again({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision: (await again({ op: 'inspect', key: 'ABC-2' })).ticket.revision })).tests[0].actor;
  assert.equal(a, b);
  // Same account, another project id: another name.
  const other = { ...PROJECT, id: '200' };
  const jira = site();
  const request = async (path) => {
    if (path.startsWith('/rest/api/3/mypermissions')) return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: false } } });
    if (path === '/rest/api/3/project/ABC') return reply(200, other);
    const res = await jira.request(path);
    if (!path.startsWith('/rest/api/3/issue/') || path.includes('changelog')) return res;
    const body = await res.json();
    return reply(res.status, res.status === 200 ? { ...body, fields: { ...body.fields, project: { id: '200' } } } : body);
  };
  const call = createProject({ request, store, now: () => new Date('2026-12-12T10:00:00.000Z') });
  const context = { extension: { project: other }, accountId: MEMBER };
  const { ticket } = await call({ payload: { op: 'inspect', key: 'ABC-2' }, context });
  const c = (await call({ payload: { op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision: ticket.revision }, context })).tests[0].actor;
  assert.match(c, /^Member [0-9a-f]{6}$/);
  assert.notEqual(c, a);
});

test('retireTest: admin only, visible ticket, inspect revision, motif; removes the test and answers {ok:true}', async () => {
  const { admin, member, store } = setup({ 'test:100:ABC-1': OLD_TEST, 'test:100:ABC-8': { ...OLD_TEST, key: 'ABC-8' } });
  const { ticket } = await admin({ op: 'inspect', key: 'ABC-1' });
  const base = { op: 'retireTest', key: 'ABC-1', revision: ticket.revision, reason: 'Team merged into Payments' };
  assert.deepEqual(await member(base), { ok: false, error: 'Only a project administrator can retire a shared test.' });
  assert.equal((await admin({ ...base, reason: '  ' })).ok, false);
  assert.equal((await admin({ ...base, revision: undefined })).ok, false);
  assert.deepEqual(await admin({ ...base, revision: 'f'.repeat(32) }), { ok: false, error: 'This ticket or its test changed. Reload it before retiring the test.' });
  assert.deepEqual(await admin({ ...base, key: 'ABC-8' }), { ok: false, error: 'Ticket not found or not accessible.' }, 'no blind purge of a ticket the admin cannot open');
  assert.deepEqual(await admin({ ...base, key: 'ABC-2', revision: (await admin({ op: 'inspect', key: 'ABC-2' })).ticket.revision }), { ok: false, error: 'This ticket has no shared test to retire.' });
  assert.ok(await store.get('test:100:ABC-1'));
  assert.deepEqual(await admin(base), { ok: true });
  assert.equal(await store.get('test:100:ABC-1'), undefined);
  assert.ok(await store.get('test:100:ABC-8'), 'the hidden test stays');
  assert.deepEqual((await admin({ op: 'inspect', key: 'ABC-1' })).tests, []);
  assert.equal((await admin(base)).ok, false, 'a replay of the same retirement is refused');
});

// ---- trace ----

test('routing shows a recent audit with pseudonymous actors and safe details; history and tests carry the actor', async () => {
  const { admin, member, store } = setup();
  const inspected = await member({ op: 'inspect', key: 'ABC-2' });
  await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'SECRET-SAVE-REASON', revision: inspected.ticket.revision });
  const { revision } = await admin({ op: 'simulate', rule: { term: 'card', team: 'Payments' } });
  await admin({ op: 'decide', rule: { term: 'card', team: 'Payments' }, choice: 'reject', reason: 'Too broad', revision });
  const approved = await approve(admin);
  await admin({ op: 'pauseRule', id: approved.activeRules[0].id });
  const before = await admin({ op: 'inspect', key: 'ABC-2' });
  await admin({ op: 'retireTest', key: 'ABC-2', revision: before.ticket.revision, reason: 'SECRET-RETIRE-REASON' });

  const out = await member({ op: 'routing' });
  const adminName = approved.decision.actor;
  assert.match(adminName, /^Member [0-9a-f]{6}$/);
  const memberName = out.audit.find((a) => a.action === 'save').actor;
  assert.notEqual(memberName, adminName);
  assert.deepEqual(out.audit.map((a) => [a.action, a.actor]), [
    ['retire', adminName], ['pause', adminName], ['approve', adminName], ['reject', adminName], ['save', memberName],
  ]);
  for (const a of out.audit) {
    assert.deepEqual(Object.keys(a).sort(), ['action', 'actor', 'at', 'detail']);
    assert.ok(!Number.isNaN(Date.parse(a.at)));
    assert.equal(typeof a.detail, 'string');
    assert.ok(a.detail.length > 0);
  }
  assert.equal(out.audit.find((a) => a.action === 'pause').detail, '"ledger sync" → Ledger');
  const text = stringify(out.audit);
  for (const secret of ['ABC-2', 'ABC-8', 'SECRET', MEMBER, ADMIN]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(out.history.map((h) => h.actor), [adminName, adminName]);
  // Pausing keeps the activation's contract and the author of the pause.
  const record = [...store.map.entries()].find(([k]) => k.startsWith('rule:100:'))[1];
  assert.equal(record.pausedBy, adminName);
  assert.equal(stringify([...store.map.values()]).includes(ADMIN), false);
});

test('records written before governance still load, without an actor', async () => {
  const legacyDecision = { choice: 'reject', rule: LEDGER_SYNC, text: 't', reason: 'old', at: '2026-12-01T00:00:00.000Z', counts: { fixes: 0, agrees: 0, breaks: 0, 'breaks-test': 0 }, measured: 0 };
  const { member } = setup({ 'test:100:ABC-1': OLD_TEST, 'decision:100:2026-12-01T00:00:00.000Z:abcdef12': legacyDecision });
  const out = await member({ op: 'routing' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.tests, [OLD_TEST]);
  assert.equal('actor' in out.history[0], false);
  assert.deepEqual(out.audit, []);
  assert.deepEqual((await member({ op: 'inspect', key: 'ABC-1' })).tests, [OLD_TEST]);
});

// ---- privacy of the shared activity ----

const unkeyed = async (projectId, accountId) => {
  const bytes = new TextEncoder().encode(JSON.stringify(['actor', projectId, accountId]));
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes), 0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `Member ${hex.slice(0, 6)}`;
};

test('the pseudonym is keyed by a per-project secret: knowing an account id and the project id does not reveal it', async () => {
  const { member, keyRequests } = setup();
  const { ticket } = await member({ op: 'inspect', key: 'ABC-2' });
  assert.deepEqual(keyRequests, [], 'reading needs no pseudonym');
  const name = (await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision: ticket.revision })).tests[0].actor;
  assert.match(name, /^Member [0-9a-f]{6}$/);
  assert.notEqual(name, await unkeyed(PROJECT.id, MEMBER), 'a public hash of the account id would let any member re-identify the author');
  const out = await member({ op: 'routing' });
  assert.equal(out.audit[0].actor, name, 'stable within the project');
  assert.deepEqual(keyRequests, ['100']);
  assert.equal(stringify(out).includes(SECRET_KEY), false, 'the key is never returned');
  const empty = memoryStore();
  const missing = createProject({ request: site().request, store: empty, pseudonymKey: async () => undefined });
  const refused = await missing({ payload: { op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'r', revision: ticket.revision }, context: ctx(MEMBER) });
  assert.deepEqual(refused, { ok: false, error: 'Something went wrong, try again.' }, 'no key: no write, never an unkeyed name');
  assert.equal(empty.map.size, 0);
});

test('the shared activity names a test component only to someone who can open that ticket, legacy entries included', async () => {
  const legacy = { action: 'save', actor: 'Member 0a0a0a', at: '2026-12-01T00:00:00.000Z', detail: 'Test → Payments' };
  // Written before the component was kept aside: a ticket key but a detail that names the component.
  const legacyRetire = { key: 'ABC-2', reason: 'SECRET-OLD', action: 'retire', actor: 'Member 0b0b0b', at: '2026-12-02T00:00:00.000Z', detail: 'Test retired (was Payments)' };
  const { admin, member, store, jira } = setup({
    'audit:100:2026-12-01T00:00:00.000Z:0000abcd': legacy, 'audit:100:2026-12-02T00:00:00.000Z:0000abce': legacyRetire,
  });
  let { ticket } = await member({ op: 'inspect', key: 'ABC-2' });
  ({ ticket } = await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'SECRET-SAVE', revision: ticket.revision }));
  await admin({ op: 'retireTest', key: 'ABC-2', revision: ticket.revision, reason: 'SECRET-RETIRE' });

  const details = async () => (await member({ op: 'routing' })).audit.map((a) => [a.action, a.detail]);
  assert.deepEqual(await details(), [['retire', 'Test retired (was Ledger)'], ['save', 'Test → Ledger'], ['retire', 'Test retired'], ['save', 'Test saved']]);

  jira.state.hidden.add('ABC-2'); // the ticket becomes restricted for the reader
  const hidden = await details();
  assert.deepEqual(hidden, [['retire', 'Test retired'], ['save', 'Test saved'], ['retire', 'Test retired'], ['save', 'Test saved']]);
  for (const secret of ['Ledger', 'Payments', 'ABC-2', 'SECRET']) assert.equal(stringify(hidden).includes(secret), false, secret);
  // Stored detail is neutral; the ticket and component stay server-side for the access check.
  for (const [k, v] of store.map) if (k.startsWith('audit:') && !k.includes(':0000abc')) assert.match(v.detail, /^Test (saved|retired)$/);
});

test('pausing writes the activation it re-read, never a stale or foreign record', async () => {
  const { admin, store } = setup();
  const id = (await approve(admin)).activeRules[0].id;
  const key = `rule:100:${id}`;
  store.map.set(key, { ...store.map.get(key), injected: 'SECRET-FIELD' });
  assert.equal((await admin({ op: 'pauseRule', id })).ok, true);
  const record = store.map.get(key);
  assert.equal('injected' in record, false);
  assert.deepEqual(Object.keys(record).sort(), ['actor', 'at', 'id', 'pausedAt', 'pausedBy', 'team', 'term']);
  assert.deepEqual((await admin({ op: 'pauseRule', id })), { ok: false, error: 'This rule is no longer active. Reload to see the current rules.' });
});

test('CI export is read-only, scoped to the verified project and contains only protected decisions', async () => {
  const { admin, store, keyRequests } = setup({
    'test:100:ABC-2': { ...OLD_TEST, key: 'ABC-2', actor: 'Member 123456', team: 'Payments' },
    'test:100:ABC-1': OLD_TEST,
    'test:101:OTHER-1': { ...OLD_TEST, key: 'OTHER-1' },
  });
  const before = [...store.map];
  const result = await admin({ op: 'exportTests', project: 'OTHER', tests: [] });
  assert.deepEqual(result, { ok: true, data: {
    schema: 'takeover-tests/v1', project: 'ABC',
    tests: [{ key: 'ABC-1', expected: 'Ledger' }, { key: 'ABC-2', expected: 'Payments' }],
  } });
  assert.deepEqual([...store.map], before);
  assert.deepEqual(keyRequests, []);
});

test('CI export rechecks administrator rights before reading any tests', async () => {
  const { admin, member, anonymous, jira, store } = setup({ 'test:100:ABC-1': OLD_TEST });
  const op = { op: 'exportTests', canManage: true, accountId: ADMIN };
  assert.equal((await admin(op)).ok, true);
  jira.state.admins.clear();
  jira.paths.length = 0;
  let queried = false;
  store.query = async () => { queried = true; throw Error('Must not query'); };
  for (const call of [admin, member, anonymous]) {
    const result = await call(op);
    assert.equal(result.ok, false);
    assert.match(result.error, /project administrator/);
  }
  assert.equal(queried, false);
  assert.ok(!jira.paths.some(p => p.includes('/issue/')));
});

test('CI export refuses an empty, restricted, stale or malformed suite rather than exporting a subset', async () => {
  const { admin, jira, store } = setup();
  const run = () => admin({ op: 'exportTests' });
  assert.match((await run()).error, /no shared tests/i);
  store.map.set('test:100:ABC-1', OLD_TEST);
  store.map.set('test:100:ABC-2', { ...OLD_TEST, key: 'ABC-2' });
  assert.equal((await run()).ok, true);
  jira.state.hidden.add('ABC-2');
  const denied = await run();
  assert.equal(denied.ok, false);
  assert.doesNotMatch(stringify(denied), /ABC-|Ledger|Owns sync|SECRET/);
  jira.state.hidden.clear();
  for (const team of ['Removed', 'Ledger!', 'Ledger\n', null]) {
    store.map.set('test:100:ABC-2', { ...OLD_TEST, key: 'ABC-2', team });
    assert.deepEqual(await run(), denied);
  }
  store.query = async () => ({ results: [{ key: 'test:100:ABC-1', value: OLD_TEST }], nextCursor: 'tail' });
  assert.equal((await run()).ok, false);
});

test('list exposes current export permissions on initial load and after revocation', async () => {
  const { admin, member, anonymous, jira } = setup();
  assert.equal((await admin({ op: 'list' })).canManage, true);
  assert.equal((await member({ op: 'list' })).canManage, false);
  assert.equal((await anonymous({ op: 'list' })).canManage, false);
  jira.state.admins.clear();
  assert.equal((await admin({ op: 'list' })).canManage, false);
});
