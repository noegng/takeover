// Concurrent governed writes through the deployed entry (src/index.js), the real `@forge/kvs` and `@forge/api` clients,
// a fake Jira and the fake KVS service of fake-forge-kvs.mjs. Interleavings are forced by holding requests, never timed.
// Contract under test: every save, retireTest, decide and pauseRule reads the project version before any read it
// validates, and its transaction commits only if that version is unchanged (a condition KVS checks, not the app).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks plain network access
import { fakeForgeKvs } from './fake-forge-kvs.mjs';

const PROJECT = { id: '100', key: 'ABC' };
const ADMIN = 'acct:admin-0001';
const MEMBER = 'acct:member-0002';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const item = (toString) => ({ field: 'Component', fieldId: 'components', fieldtype: 'jira', fromString: null, toString });

function routed(key, summary, team, updated) {
  return {
    body: { id: `1${key.split('-')[1]}`, key, fields: { summary, created: '2026-03-01T09:00:00.000+0000', updated, project: { id: PROJECT.id, key: 'ABC' }, components: [{ id: '1', name: team }] } },
    histories: [{ created: '2026-03-02T09:00:00.000+0000', items: [item(team)] }],
  };
}

function fakeJira() {
  const issues = {
    'ABC-1': routed('ABC-1', 'Ledger sync drops refunds', 'Payments', '2026-03-09T00:00:00.000+0000'),
    'ABC-2': routed('ABC-2', 'Ledger sync stalls on retries', 'Payments', '2026-03-08T00:00:00.000+0000'),
    'ABC-3': routed('ABC-3', 'Card payment declined', 'Payments', '2026-03-07T00:00:00.000+0000'),
  };
  const state = { admins: new Set([ADMIN]), caller: null };
  return {
    state,
    request(path) {
      const url = new URL(path, 'https://jira.invalid');
      if (url.pathname === '/rest/api/3/mypermissions') return json(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: state.admins.has(state.caller) } } });
      if (url.pathname === '/rest/api/3/project/ABC') return json(200, { id: PROJECT.id, key: 'ABC' });
      if (url.pathname === '/rest/api/3/project/ABC/components') return json(200, ['Payments', 'Platform', 'Ledger'].map((name, id) => ({ id: String(id), name })));
      if (url.pathname === '/rest/api/3/search/jql') return json(200, { issues: Object.values(issues).map((i) => i.body), isLast: true });
      const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
      if (!m || !issues[m[1]]) return json(404, { errorMessages: ['no'] });
      if (!m[2]) return json(200, issues[m[1]].body);
      const h = issues[m[1]].histories;
      return json(200, { startAt: 0, maxResults: 100, total: h.length, isLast: true, values: h });
    },
  };
}

let kvs;
let jira;
globalThis.__forge_runtime__ = { metrics: { counter: () => ({ incr() {} }), timing: () => ({ measure: () => ({ stop() {} }) }) } };
globalThis.__forge_fetch__ = async (target, path, init) => (target.type === 'kvs' ? kvs.handle(path, init) : jira.request(path));
const { handler } = await import('../src/index.js');

beforeEach(() => {
  kvs = fakeForgeKvs();
  jira = fakeJira();
});

const ctx = () => ({ extension: { project: { ...PROJECT } } });
function as(accountId) {
  return async (payload) => {
    jira.state.caller = accountId;
    // The Forge runtime hands the caller to @forge/resolver as the principal of the invocation.
    return handler({ call: { functionKey: 'project', payload }, context: ctx() }, { principal: { accountId } });
  };
}
const admin = as(ADMIN);
const member = as(MEMBER);
const LEDGER_SYNC = { term: 'ledger sync', team: 'Ledger' };

const isTransaction = (path) => path === '/api/v1/transaction';
const writes = (prefix) => (path, body) => isTransaction(path) && body.set?.some((s) => s.key.startsWith(prefix));
const plainKeys = (prefix) => [...kvs.plain.keys()].filter((k) => k.startsWith(prefix));
const version = () => kvs.fence(PROJECT.id)?.version ?? 0;

async function revisionOf(call, key) {
  const view = await call({ op: 'inspect', key });
  assert.equal(view.ok, true, view.error);
  return view.ticket.revision;
}
async function save(call, key, team, reason = 'Owns it') {
  return call({ op: 'save', key, team, reason, revision: await revisionOf(call, key) });
}
async function measured(rule = LEDGER_SYNC) {
  const out = await admin({ op: 'simulate', rule });
  assert.equal(out.ok, true, out.error);
  return out.revision;
}
async function approve(rule = LEDGER_SYNC) {
  return admin({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision: await measured(rule) });
}

test('jury race: a test saved during the commit of an approval it contradicts leaves no active rule', async () => {
  const revision = await measured();
  const held = kvs.hold(writes('rule:100:'));
  const deciding = admin({ op: 'decide', rule: LEDGER_SYNC, choice: 'approve', reason: 'Sync belongs to Ledger', revision });
  await held.arrival;
  const saved = await save(admin, 'ABC-1', 'Payments');
  assert.equal(saved.ok, true, saved.error);
  await held.release();
  const decided = await deciding;
  assert.deepEqual(decided, { ok: false, error: 'Tickets or shared tests changed since this measure. Measure the rule again before deciding.' });
  const routing = await admin({ op: 'routing' });
  assert.deepEqual(routing.activeRules, []);
  assert.deepEqual(routing.history, []);
  assert.deepEqual(plainKeys('rule:'), []);
  assert.deepEqual(plainKeys('decision:'), []);
  assert.equal(kvs.plain.get('test:100:ABC-1').team, 'Payments');
  // Measured again, the contradicting test now blocks the approval.
  const again = await approve();
  assert.equal(again.ok, false);
  assert.match(again.error, /Approval is blocked/);
});

test('the other order: an approval committed during a save on another ticket keeps both', async () => {
  const revision = await revisionOf(admin, 'ABC-3');
  const held = kvs.hold(writes('test:100:ABC-3'));
  const saving = admin({ op: 'save', key: 'ABC-3', team: 'Platform', reason: 'Cards', revision });
  await held.arrival;
  const approved = await approve();
  assert.equal(approved.ok, true, approved.error);
  await held.release();
  const saved = await saving;
  assert.equal(saved.ok, true, saved.error);
  assert.equal(kvs.plain.get('test:100:ABC-3').team, 'Platform');
  assert.equal((await admin({ op: 'routing' })).activeRules.length, 1);
  assert.equal(version(), 2, 'one version per committed write, the conflicting attempt wrote nothing');
});

test('two members creating the first test of one ticket: the second is refused, never overwrites', async () => {
  const revision = await revisionOf(member, 'ABC-2');
  const held = kvs.hold(writes('test:100:ABC-2'));
  const first = member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'first', revision });
  await held.arrival;
  const second = await as('acct:member-0003')({ op: 'save', key: 'ABC-2', team: 'Platform', reason: 'second', revision });
  assert.equal(second.ok, true, second.error);
  await held.release();
  assert.deepEqual(await first, { ok: false, error: 'This ticket or its test changed. Reload it before saving.' });
  assert.equal(kvs.plain.get('test:100:ABC-2').reason, 'second');
  assert.equal(plainKeys('audit:').length, 1);
});

test('pausing a rule replaced during the pause commit is refused; the replacement stays active', async () => {
  const { activeRules: [first] } = await approve();
  const held = kvs.hold(writes(`rule:100:${first.id}`));
  const pausing = admin({ op: 'pauseRule', id: first.id });
  await held.arrival;
  const replaced = await approve({ term: 'ledger sync', team: 'Platform' });
  assert.equal(replaced.ok, true, replaced.error);
  await held.release();
  assert.deepEqual(await pausing, { ok: false, error: 'This rule is no longer active. Reload to see the current rules.' });
  const [active] = (await admin({ op: 'routing' })).activeRules;
  assert.equal(active.team, 'Platform');
  assert.equal(kvs.plain.get(`rule:100:${first.id}`).pausedAt, undefined, 'the late pause wrote nothing');
});

test('retiring a test replaced during the retire commit is refused; the replacement stays', async () => {
  assert.equal((await save(admin, 'ABC-2', 'Ledger')).ok, true);
  const revision = await revisionOf(admin, 'ABC-2');
  const held = kvs.hold((path, body) => isTransaction(path) && body.delete?.some((d) => d.key === 'test:100:ABC-2'));
  const retiring = admin({ op: 'retireTest', key: 'ABC-2', reason: 'obsolete', revision });
  await held.arrival;
  assert.equal((await save(admin, 'ABC-2', 'Platform', 'replaced')).ok, true);
  await held.release();
  assert.deepEqual(await retiring, { ok: false, error: 'This ticket or its test changed. Reload it before retiring the test.' });
  assert.equal(kvs.plain.get('test:100:ABC-2').team, 'Platform');
});

test('saves on different tickets at the same time both succeed after one internal retry', async () => {
  const revision = await revisionOf(member, 'ABC-2');
  const held = kvs.hold(writes('test:100:ABC-2'));
  const first = member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'two', revision });
  await held.arrival;
  assert.equal((await save(member, 'ABC-3', 'Platform')).ok, true);
  await held.release();
  assert.equal((await first).ok, true);
  assert.deepEqual(plainKeys('test:').sort(), ['test:100:ABC-2', 'test:100:ABC-3']);
});

test('a late transaction, landing after the client gave up and another write committed, changes nothing', async () => {
  const revision = await revisionOf(member, 'ABC-2');
  const late = kvs.hold(writes('test:100:ABC-2'), { dropResponse: true });
  const lost = await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'late', revision });
  assert.deepEqual(lost, { ok: false, error: 'Something went wrong, try again.' });
  assert.equal((await save(member, 'ABC-2', 'Platform', 'retried')).ok, true);
  const response = await late.release();
  assert.equal(response.status, 400);
  assert.equal(JSON.parse(await response.text()).code, 'CONDITIONAL_CHECK_FAILED');
  assert.equal(kvs.plain.get('test:100:ABC-2').reason, 'retried');
  assert.equal(version(), 1);
});

test('a late transaction that lands before any other write commits exactly what it validated, then fences the retry', async () => {
  const revision = await revisionOf(member, 'ABC-2');
  const late = kvs.hold(writes('test:100:ABC-2'), { dropResponse: true });
  assert.equal((await member({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'late', revision })).ok, false);
  assert.equal((await late.release()).status, 200);
  assert.equal(kvs.plain.get('test:100:ABC-2').reason, 'late');
  // The user retries with the revision they had: refused, nothing overwritten.
  assert.deepEqual(await member({ op: 'save', key: 'ABC-2', team: 'Platform', reason: 'retry', revision }), { ok: false, error: 'This ticket or its test changed. Reload it before saving.' });
});

test('a slow read answered before a concurrent save cannot carry a stale measure into the approval', async () => {
  const revision = await measured();
  // The decide's read of shared tests is answered now (no test yet) but delivered after a contradicting save commits.
  const slow = kvs.hold((path, body) => path === '/api/v1/query' && body.where?.[0]?.values?.[0] === 'test:100:', { serveAtArrival: true });
  const deciding = admin({ op: 'decide', rule: LEDGER_SYNC, choice: 'approve', reason: 'Sync belongs to Ledger', revision });
  await slow.arrival;
  assert.equal((await save(admin, 'ABC-1', 'Payments')).ok, true);
  await slow.release();
  assert.equal((await deciding).ok, false);
  assert.deepEqual(plainKeys('rule:'), []);
});

test('each governed op reads the project version before any store read it validates', async () => {
  await approve();
  const ops = [
    async () => save(admin, 'ABC-2', 'Ledger'),
    async () => admin({ op: 'retireTest', key: 'ABC-2', reason: 'r', revision: await revisionOf(admin, 'ABC-2') }),
    async () => approve({ term: 'refunds', team: 'Payments' }),
    async () => admin({ op: 'pauseRule', id: (await admin({ op: 'routing' })).activeRules[0].id }),
  ];
  for (const run of ops) {
    const start = kvs.log.length;
    const pending = run();
    const out = await pending;
    assert.equal(out.ok, true, out.error);
    // Only the requests of the write itself: from its version read to its transaction.
    const entries = kvs.log.slice(start);
    const tx = entries.findIndex((e) => isTransaction(e.path));
    const fenceRead = entries.findLastIndex((e, i) => i < tx && e.path === '/api/v1/entity/get');
    assert.ok(fenceRead !== -1, 'the version is read');
    const validated = entries.slice(fenceRead + 1, tx);
    assert.ok(validated.some((e) => e.path === '/api/v1/get' || e.path === '/api/v1/query'), 'its reads come after the version');
    const fenceSet = entries[tx].body.set.filter((s) => s.entityName);
    assert.equal(fenceSet.length, 1);
    assert.equal(fenceSet[0].key, PROJECT.id);
  }
  assert.equal(version(), 5);
});

test('a failed transaction writes nothing and leaves no lock: the next write succeeds', async () => {
  kvs.failNext((path) => isTransaction(path));
  assert.deepEqual(await save(member, 'ABC-2', 'Ledger'), { ok: false, error: 'Something went wrong, try again.' });
  assert.deepEqual(plainKeys('test:'), []);
  assert.deepEqual(plainKeys('audit:'), []);
  assert.equal(version(), 0);
  assert.equal((await save(member, 'ABC-2', 'Ledger')).ok, true);
});

test('an unreadable project version refuses before any transaction', async () => {
  kvs.failNext((path) => path === '/api/v1/entity/get');
  assert.deepEqual(await save(member, 'ABC-2', 'Ledger'), { ok: false, error: 'Something went wrong, try again.' });
  assert.equal(kvs.log.some((e) => isTransaction(e.path)), false);
});

test('a corrupted project version is never trusted', async () => {
  kvs.entityData.set('project-fence\u0000100', { version: -1 });
  assert.deepEqual(await save(member, 'ABC-2', 'Ledger'), { ok: false, error: 'Something went wrong, try again.' });
  assert.equal(kvs.log.some((e) => isTransaction(e.path)), false);
});

test('sustained contention is refused cleanly after a bounded number of attempts', async () => {
  for (let i = 0; i < 3; i += 1) kvs.failNext((path) => isTransaction(path), 400, 'CONDITIONAL_CHECK_FAILED');
  assert.deepEqual(await save(member, 'ABC-2', 'Ledger'), { ok: false, error: 'Another change was saved at the same time. Reload and try again.' });
  assert.equal(kvs.log.filter((e) => isTransaction(e.path)).length, 3);
  assert.deepEqual(plainKeys('test:'), []);
});

test('data written before the project version existed is kept and governed by the first guarded write', async () => {
  const legacy = { key: 'ABC-2', team: 'Ledger', reason: 'legacy', at: '2026-12-01T00:00:00.000Z' };
  kvs.plain.set('test:100:ABC-2', legacy);
  assert.equal(kvs.fence(PROJECT.id), undefined);
  const out = await member({ op: 'save', key: 'ABC-3', team: 'Platform', reason: 'new', revision: await revisionOf(member, 'ABC-3') });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(kvs.plain.get('test:100:ABC-2'), legacy);
  assert.equal(version(), 1);
  const [first] = kvs.log.filter((e) => isTransaction(e.path));
  assert.deepEqual(first.body.set.find((s) => s.entityName).conditions, { and: [{ property: 'version', condition: 'NOT_EXISTS', values: [true] }] });
});

test('reads and the other project are untouched by the guard', async () => {
  await approve();
  const before = version();
  for (const payload of [{ op: 'routing' }, { op: 'list' }, { op: 'suggest', title: 'Ledger sync' }, { op: 'simulate', rule: LEDGER_SYNC }, { op: 'check', key: 'ABC-2', team: 'Ledger' }]) {
    assert.equal((await member(payload)).ok, true, payload.op);
  }
  assert.equal(version(), before, 'reads never bump the version');
  assert.equal(kvs.fence('999'), undefined);
});

test('offline stores get the same contract within one process: a stale commit is refused and writes nothing', async () => {
  const { guardInProcess, StoreConflict } = await import('../src/kvs-store.mjs');
  const map = new Map();
  const raw = { get: async (k) => map.get(k), query: async () => ({ results: [] }), set: async (k, v) => { map.set(k, v); }, delete: async (k) => { map.delete(k); } };
  const a = guardInProcess(raw);
  const b = guardInProcess(raw);
  const seen = await a.version('100');
  assert.equal(await b.version('100'), seen, 'one version per store object, shared by every wrapper');
  await b.commit([['test:100:ABC-1', 'b']], [], { project: '100', version: seen });
  await assert.rejects(a.commit([['test:100:ABC-1', 'a']], [], { project: '100', version: seen }), StoreConflict);
  assert.equal(map.get('test:100:ABC-1'), 'b');
  assert.equal(await a.version('101'), 0, 'projects are independent');
});

test('offline stores: the version is handed out only once the writes of the commit that produced it are applied', async () => {
  const { guardInProcess } = await import('../src/kvs-store.mjs');
  const map = new Map();
  let finish;
  const raw = {
    get: async (k) => map.get(k), query: async () => ({ results: [] }),
    set: (k, v) => new Promise((resolve) => { finish = () => { map.set(k, v); resolve(); }; }),
  };
  const store = guardInProcess(raw);
  const committing = store.commit([['test:100:ABC-1', 'saved']], [], { project: '100', version: 0 });
  let read;
  const reading = store.version('100').then(async (v) => { read = { v, value: await store.get('test:100:ABC-1') }; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(read, undefined, 'no version while the write is in flight');
  finish();
  await committing;
  await reading;
  assert.deepEqual(read, { v: 1, value: 'saved' });
});
