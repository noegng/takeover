// Active routing rules (ROUTING-V2): approvals that recommend a team, pause, suggest and the rule-aware check.
// Offline: a fake Jira whose tickets and components can change between calls, and a store shared by every call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks network access
import { currentRules, routeTitle } from '../src/routing-loop.mjs';
import { createProject } from '../src/project.mjs';

// ---- pure ----

const rule = (term, team, at, id) => ({ term, team, at, id });

test('the current rule of a term is its latest activation; a paused latest leaves the term without rule', () => {
  const activations = [
    rule('ledger sync', 'Payments', '2026-12-01T00:00:00.000Z', 'a'),
    rule('ledger sync', 'Ledger', '2026-12-02T00:00:00.000Z', 'b'),
    { ...rule('refund', 'Ledger', '2026-12-03T00:00:00.000Z', 'c'), pausedAt: '2026-12-04T00:00:00.000Z' },
    rule('refund', 'Payments', '2026-12-02T00:00:00.000Z', 'd'),
    rule('card', 'Payments', '2026-12-01T00:00:00.000Z', 'e'),
  ];
  assert.deepEqual(currentRules(activations), [rule('ledger sync', 'Ledger', '2026-12-02T00:00:00.000Z', 'b'), rule('card', 'Payments', '2026-12-01T00:00:00.000Z', 'e')]);
});

test('routeTitle: a test wins, one team routes, distinct teams conflict, a removed component is unavailable', () => {
  const rules = [rule('ledger sync', 'Ledger', 'x', '1'), rule('refunds', 'Payments', 'x', '2'), rule('card', 'Gone', 'x', '3')];
  const teams = ['Payments', 'Ledger'];
  const test = { key: 'ABC-1', team: 'Platform', reason: 'SECRET', at: 'x' };
  assert.deepEqual(routeTitle({ title: 'Ledger sync drops refunds', test, rules, teams }), { source: 'test', team: 'Platform', matches: [rules[0], rules[1]] });
  assert.deepEqual(routeTitle({ title: 'Ledger sync drops refunds', test: null, rules, teams }), { source: 'conflict', team: null, matches: [rules[0], rules[1]] });
  assert.deepEqual(routeTitle({ title: 'Ledger sync stalls', test: null, rules, teams }), { source: 'rule', team: 'Ledger', matches: [rules[0]] });
  assert.deepEqual(routeTitle({ title: 'Card declined', test: null, rules, teams }), { source: 'unavailable', team: null, matches: [rules[2]] });
  assert.deepEqual(routeTitle({ title: 'Kernel panic', test: null, rules, teams }), { source: 'none', team: null, matches: [] });
  // Literal terms, as in the simulator: "sync" alone is not "ledger sync".
  assert.equal(routeTitle({ title: 'Sync ledger', test: null, rules, teams }).source, 'none');
});

// ---- resolver with fakes ----

const PROJECT = { id: '100', key: 'ABC' };
const context = { extension: { project: { ...PROJECT } }, accountId: 'acct:reviewer-0001' };
const reply = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => structuredClone(body) });
const item = (toString) => ({ field: 'Component', fieldId: 'components', fieldtype: 'jira', fromString: null, toString });

function routed(key, summary, team, updated) {
  return {
    body: { id: `1${key.split('-')[1]}`, key, fields: { summary, created: '2026-03-01T09:00:00.000+0000', updated, project: { id: PROJECT.id, key: 'ABC' }, components: [{ id: '1', name: team }], description: 'SECRET-DESCRIPTION' } },
    histories: [{ created: '2026-03-02T09:00:00.000+0000', items: [item(team)] }],
  };
}

function site() {
  const issues = {
    'ABC-1': routed('ABC-1', 'Ledger sync drops refunds', 'Payments', '2026-03-09T00:00:00.000+0000'),
    'ABC-2': routed('ABC-2', 'Ledger sync stalls on retries', 'Payments', '2026-03-08T00:00:00.000+0000'),
    'ABC-3': routed('ABC-3', 'Card payment declined', 'Payments', '2026-03-07T00:00:00.000+0000'),
    'ABC-4': routed('ABC-4', 'Refund export broken', 'Payments', '2026-03-06T00:00:00.000+0000'),
    'ABC-8': routed('ABC-8', 'SECRET-TITLE ledger sync payroll', 'Payments', '2026-03-05T00:00:00.000+0000'),
  };
  const state = { issues, teams: ['Payments', 'Platform', 'Ledger'], hidden: new Set(['ABC-8']), project: true };
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    const url = new URL(path, 'https://jira.invalid');
    if (!state.project) return reply(404, { errorMessages: ['SECRET-ERROR'] });
    // The caller administers the project: governance has its own suite (governance.test.mjs).
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } });
    if (url.pathname === '/rest/api/3/project/ABC') return reply(200, { id: PROJECT.id, key: 'ABC' });
    if (url.pathname === '/rest/api/3/project/ABC/components') return reply(200, state.teams.map((name, id) => ({ id: String(id), name })));
    const visible = (key) => issues[key] && !state.hidden.has(key);
    if (url.pathname === '/rest/api/3/search/jql') {
      const found = Object.keys(issues).filter(visible).sort((a, b) => issues[b].body.fields.updated.localeCompare(issues[a].body.fields.updated));
      return reply(200, { issues: found.map((k) => issues[k].body), isLast: true });
    }
    const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
    if (!m || !visible(m[1])) return reply(404, { errorMessages: ['SECRET-ERROR'] });
    if (!m[2]) return reply(200, issues[m[1]].body);
    const h = issues[m[1]].histories;
    return reply(200, { startAt: 0, maxResults: 100, total: h.length, isLast: true, values: h });
  };
  return { state, request, paths };
}

function appStore(initial = {}) {
  const map = new Map(Object.entries(structuredClone(initial)));
  const writes = [];
  return {
    map, writes,
    async get(key) { return structuredClone(map.get(key)); },
    async set(key, value) { writes.push(key); map.set(key, structuredClone(value)); },
    async query({ prefix }) {
      return { results: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, value: structuredClone(map.get(key)) })) };
    },
  };
}

function setup(initial) {
  const jira = site();
  const store = appStore(initial);
  let clock = Date.parse('2026-12-12T10:00:00.000Z');
  const now = () => new Date((clock += 1000));
  // A fresh backend per call: only the store survives between invocations ("after reload").
  const call = (payload) => createProject({ request: jira.request, store, now })({ payload, context });
  const approve = async (rule, reason = 'Sync belongs to Ledger') => {
    const { revision } = await call({ op: 'simulate', rule });
    return call({ op: 'decide', rule, choice: 'approve', reason, revision });
  };
  return { jira, store, call, approve };
}

const LEDGER_SYNC = { term: 'ledger sync', team: 'Ledger' };
const shapeOf = (r) => Object.keys(r).sort().join(',');

test('routing and decide expose no active rule before any new approval; old approvals stay history only', async () => {
  const old = { choice: 'approve', rule: LEDGER_SYNC, text: 'x', reason: 'old', at: '2026-12-01T00:00:00.000Z', counts: {}, measured: 3, revision: 'r' };
  const { call, store } = setup({ 'decision:100:2026-12-01T00:00:00.000Z:rrrrrrrr': old });
  const routing = await call({ op: 'routing' });
  assert.deepEqual(routing.activeRules, []);
  assert.equal(routing.history.length, 1);
  assert.equal((await call({ op: 'suggest', title: 'Ledger sync broken' })).source, 'none');
  const { revision } = await call({ op: 'simulate', rule: LEDGER_SYNC });
  const rejected = await call({ op: 'decide', rule: LEDGER_SYNC, choice: 'reject', reason: '', revision });
  assert.equal(rejected.ok, true, rejected.error);
  assert.deepEqual(rejected.activeRules, []);
  assert.equal(store.writes.some((k) => k.startsWith('rule:')), false, 'a rejection activates nothing');
});

test('an approval becomes the active rule of its term, keeps the history shape and survives a reload', async () => {
  const { call, approve } = setup();
  const out = await approve(LEDGER_SYNC);
  assert.equal(out.ok, true, out.error);
  assert.equal(out.activeRules.length, 1);
  const [active] = out.activeRules;
  assert.deepEqual(shapeOf(active), 'at,id,team,term');
  assert.deepEqual({ term: active.term, team: active.team }, LEDGER_SYNC);
  assert.match(active.id, /^[0-9a-f]{32}$/);
  assert.equal(shapeOf(out.decision), 'actor,at,choice,counts,measured,reason,revision,rule,text');
  assert.equal(shapeOf(out.history[0]), 'actor,at,choice,counts,measured,reason,rule,text');
  assert.deepEqual((await call({ op: 'routing' })).activeRules, [active]);
});

test('a rejection never deactivates the active rule of the same term', async () => {
  const { call, approve } = setup();
  const { activeRules } = await approve(LEDGER_SYNC);
  const { revision } = await call({ op: 'simulate', rule: { term: 'ledger sync', team: 'Platform' } });
  const out = await call({ op: 'decide', rule: { term: 'ledger sync', team: 'Platform' }, choice: 'reject', reason: '', revision });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.activeRules, activeRules);
});

test('one active rule per term: a new approval replaces the target, and pausing it never brings the old one back', async () => {
  const { call, approve } = setup();
  const first = (await approve(LEDGER_SYNC)).activeRules[0];
  const second = (await approve({ term: 'Ledger  Sync', team: 'Platform' })).activeRules;
  assert.equal(second.length, 1);
  assert.equal(second[0].team, 'Platform');
  assert.notEqual(second[0].id, first.id);
  // The replaced activation can no longer be paused: only the exact current one.
  assert.deepEqual(await call({ op: 'pauseRule', id: first.id }), { ok: false, error: 'This rule is no longer active. Reload to see the current rules.' });
  const paused = await call({ op: 'pauseRule', id: second[0].id });
  assert.deepEqual(paused, { ok: true, activeRules: [] });
  assert.deepEqual((await call({ op: 'routing' })).activeRules, [], 'Ledger does not silently come back');
  assert.equal((await call({ op: 'suggest', title: 'Ledger sync broken' })).source, 'none');
  // Pausing twice is refused, and the term returns only through a fresh measure and approval.
  assert.equal((await call({ op: 'pauseRule', id: second[0].id })).ok, false);
  const again = await approve(LEDGER_SYNC);
  assert.equal(again.activeRules[0].team, 'Ledger');
  assert.notEqual(again.activeRules[0].id, first.id);
});

test('pausing keeps history, shared tests and Jira untouched, and refuses foreign or malformed ids', async () => {
  const { call, approve, store, jira } = setup({ 'test:100:ABC-3': { key: 'ABC-3', team: 'Payments', reason: 'r', at: '2026-12-01T00:00:00.000Z' } });
  const { activeRules: [active] } = await approve(LEDGER_SYNC);
  const before = new Map(store.map);
  for (const id of [undefined, '', 'x'.repeat(32), '../decision', { id: active.id }]) {
    assert.equal((await call({ op: 'pauseRule', id })).ok, false, String(id));
  }
  assert.equal((await call({ op: 'pauseRule', id: active.id })).ok, true);
  const changed = [...store.map].filter(([k, v]) => JSON.stringify(before.get(k)) !== JSON.stringify(v)).map(([k]) => k);
  assert.equal(changed.length, 2);
  assert.equal(changed[0], `rule:100:${active.id}`);
  assert.match(changed[1], /^audit:100:/, 'and the line recording who paused it');
  const { pausedAt, pausedBy, ...kept } = store.map.get(changed[0]);
  assert.deepEqual(kept, before.get(changed[0]), 'the activation keeps its fields');
  assert.ok(pausedAt && pausedBy);
  assert.equal((await call({ op: 'routing' })).history.length, 1);
  assert.equal((await call({ op: 'check', key: 'ABC-3', team: 'Payments' })).verdict, 'pass');
  assert.ok(jira.paths.every((p) => p.startsWith('/rest/api/3/')));
});

test('a rule of another project is neither listed, used nor pausable here', async () => {
  const foreign = { term: 'ledger sync', team: 'Ledger', at: '2026-12-01T00:00:00.000Z', id: 'f'.repeat(32) };
  const { call } = setup({ [`rule:555:${'f'.repeat(32)}`]: foreign });
  assert.deepEqual((await call({ op: 'routing' })).activeRules, []);
  assert.equal((await call({ op: 'suggest', title: 'Ledger sync' })).source, 'none');
  assert.equal((await call({ op: 'pauseRule', id: foreign.id })).ok, false);
});

test('a stale measure activates nothing', async () => {
  const { call, store } = setup();
  const { revision } = await call({ op: 'simulate', rule: LEDGER_SYNC });
  await store.set('test:100:ABC-2', { key: 'ABC-2', team: 'Ledger', reason: 'r', at: '2026-12-05T00:00:00.000Z' });
  const out = await call({ op: 'decide', rule: LEDGER_SYNC, choice: 'approve', reason: 'ok', revision });
  assert.match(out.error, /Measure the rule again/);
  assert.deepEqual((await call({ op: 'routing' })).activeRules, []);
});

test('suggest by title: hypothetical, trimmed, never persisted, exactly one input', async () => {
  const { call, approve, store } = setup();
  await approve(LEDGER_SYNC);
  const writes = store.writes.length;
  const out = await call({ op: 'suggest', title: '  Ledger sync loses events  ' });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.source, 'rule');
  assert.equal(out.team, 'Ledger');
  assert.equal(out.matches.length, 1);
  assert.equal(shapeOf(out), 'matches,ok,source,team');
  assert.equal(shapeOf(out.matches[0]), 'at,id,team,term');
  assert.deepEqual(await call({ op: 'suggest', title: 'Kernel panic' }), { ok: true, source: 'none', team: null, matches: [] });
  for (const bad of [{}, { title: '   ' }, { title: 'x'.repeat(256) }, { title: 7 }, { title: 'Ledger sync', key: 'ABC-1' }, { key: 'ABC-1', title: '' }]) {
    const refused = await call({ op: 'suggest', ...bad });
    assert.equal(refused.ok, false, JSON.stringify(bad));
    assert.equal(typeof refused.error, 'string');
  }
  assert.equal((await call({ op: 'suggest', title: 'x'.repeat(255) })).ok, true);
  assert.equal(store.writes.length, writes, 'suggest writes nothing');
});

test('suggest by key reads the current summary as the user, and the issue test wins over rules', async () => {
  const { call, approve, store, jira } = setup();
  await approve(LEDGER_SYNC);
  await approve({ term: 'refunds', team: 'Payments' });
  assert.equal((await call({ op: 'suggest', key: 'ABC-2' })).team, 'Ledger');
  const conflict = await call({ op: 'suggest', key: 'ABC-1' });
  assert.deepEqual([conflict.source, conflict.team, conflict.matches.map((m) => m.term).sort()], ['conflict', null, ['ledger sync', 'refunds']]);
  await store.set('test:100:ABC-1', { key: 'ABC-1', team: 'Platform', reason: 'SECRET-REASON', at: '2026-12-05T00:00:00.000Z' });
  const tested = await call({ op: 'suggest', key: 'ABC-1' });
  assert.deepEqual([tested.source, tested.team, tested.matches.length], ['test', 'Platform', 2]);
  assert.doesNotMatch(JSON.stringify(tested), /SECRET|Ledger sync drops/);
  // The current summary is used, not the title at decision time.
  jira.state.issues['ABC-2'].body.fields.summary = 'Card payment retries';
  assert.equal((await call({ op: 'suggest', key: 'ABC-2' })).source, 'none');
  // A ticket the user cannot open, of another project or malformed: refused, nothing leaks.
  for (const key of ['ABC-8', 'ABC-99', 'XYZ-1', 'abc-1', '']) {
    const out = await call({ op: 'suggest', key });
    assert.equal(out.ok, false, key);
    assert.doesNotMatch(JSON.stringify(out), /SECRET/);
  }
});

test('a removed target component keeps its rule pausable but routes nothing', async () => {
  const { call, approve, jira } = setup();
  const { activeRules: [active] } = await approve(LEDGER_SYNC);
  jira.state.teams = ['Payments', 'Platform'];
  assert.deepEqual((await call({ op: 'routing' })).activeRules, [active]);
  assert.deepEqual(await call({ op: 'suggest', title: 'Ledger sync' }), { ok: true, source: 'unavailable', team: null, matches: [active] });
  assert.deepEqual(await call({ op: 'check', key: 'ABC-2', team: 'Ledger' }), { ok: true, verdict: 'untested', tests: [], source: 'unavailable', team: null, matches: [active] });
  assert.deepEqual(await call({ op: 'pauseRule', id: active.id }), { ok: true, activeRules: [] });
});

test('check keeps the legacy shapes for a test and for no match, and uses the same rules otherwise', async () => {
  const { call, approve, store } = setup({ 'test:100:ABC-3': { key: 'ABC-3', team: 'Payments', reason: 'r', at: '2026-12-01T00:00:00.000Z' } });
  const { activeRules: [active] } = await approve(LEDGER_SYNC, 'ok');
  await approve({ term: 'card', team: 'Ledger' }, 'ok').then((r) => assert.equal(r.ok, false, 'the ABC-3 test blocks this rule'));
  assert.deepEqual(await call({ op: 'check', key: 'ABC-3', team: 'Ledger' }), { ok: true, verdict: 'blocked', tests: [{ key: 'ABC-3', team: 'Payments', reason: 'r', at: '2026-12-01T00:00:00.000Z' }] });
  assert.deepEqual(await call({ op: 'check', key: 'ABC-4', team: 'Ledger' }), { ok: true, verdict: 'untested', tests: [] });
  assert.deepEqual(await call({ op: 'check', key: 'ABC-1', team: ' Ledger ' }), { ok: true, verdict: 'pass', tests: [], source: 'rule', team: 'Ledger', matches: [active] });
  assert.deepEqual(await call({ op: 'check', key: 'ABC-1', team: 'Payments' }), { ok: true, verdict: 'blocked', tests: [], source: 'rule', team: 'Ledger', matches: [active] });
  await approve({ term: 'refunds', team: 'Payments' });
  const conflict = await call({ op: 'check', key: 'ABC-1', team: 'Ledger' });
  assert.deepEqual([conflict.verdict, conflict.source, conflict.team, conflict.tests, conflict.matches.length], ['untested', 'conflict', null, [], 2]);
  // Suggest and check agree on every ticket.
  for (const key of ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4']) {
    const s = await call({ op: 'suggest', key });
    const c = await call({ op: 'check', key, team: 'Ledger' });
    if (s.source === 'none' || s.source === 'test') continue;
    assert.deepEqual([c.source, c.team, c.matches], [s.source, s.team, s.matches], key);
  }
  assert.equal(store.writes.filter((k) => k.startsWith('test:')).length, 0);
});

test('active rules are listed beyond the 20-entry history', async () => {
  const { call, approve } = setup();
  const words = ['ledger', 'sync', 'drops', 'refunds', 'stalls', 'retries', 'card', 'payment', 'declined', 'refund', 'export', 'broken'];
  for (const term of words) for (const team of ['Platform', 'Ledger']) assert.equal((await approve({ term, team }, 'ok')).ok, true);
  const out = await call({ op: 'routing' });
  assert.equal(out.history.length, 20);
  assert.equal(out.activeRules.length, words.length);
  assert.ok(out.activeRules.every((r) => r.team === 'Ledger'));
});

test('a project the user can no longer open refuses every new op', async () => {
  const { call, approve, jira } = setup();
  const { activeRules: [active] } = await approve(LEDGER_SYNC);
  jira.state.project = false;
  for (const payload of [{ op: 'suggest', title: 'Ledger sync' }, { op: 'suggest', key: 'ABC-1' }, { op: 'pauseRule', id: active.id }]) {
    assert.deepEqual(await call(payload), { ok: false, error: 'Project not found or not accessible.' });
  }
});

test('an unreadable store page refuses instead of truncating the active rules', async () => {
  const { call, approve, store } = setup();
  await approve(LEDGER_SYNC);
  const query = store.query;
  let pages = 0;
  store.query = async (q) => (q.prefix.startsWith('rule:') ? { results: [], nextCursor: `c${(pages += 1)}` } : query(q));
  const out = await call({ op: 'suggest', title: 'Ledger sync' });
  assert.equal(out.ok, false);
});

test('transaction failure cannot leave a history entry for an approval which never activated', async () => {
  const { store, approve } = setup();
  const writes = [];
  store.commit = async (sets, deletes) => {
    writes.push({ sets, deletes });
    throw new Error('transaction unavailable');
  };
  assert.deepEqual(await approve(LEDGER_SYNC), { ok: false, error: 'Something went wrong, try again.' });
  assert.equal(writes.length, 1, 'history, audit and activation go in one transaction');
  const [[historyKey, decision], [auditKey], [activationKey, activation]] = writes[0].sets;
  assert.deepEqual(writes[0].deletes, []);
  assert.match(historyKey, /^decision:100:/);
  assert.match(auditKey, /^audit:100:/);
  assert.equal(activationKey, 'rule:100:' + activation.id);
  assert.equal(activation.term, decision.rule.term);
  assert.equal(store.map.size, 0);
});

test('overlapping terms warn before approval and a changed rule invalidates the measurement', async () => {
  const { call, approve } = setup();
  const rule = { term: 'sync', team: 'Platform' };
  const draft = await call({ op: 'simulate', rule });
  await approve(LEDGER_SYNC);
  const stale = await call({ op: 'decide', choice: 'approve', rule, revision: draft.revision, reason: 'Reviewed' });
  assert.equal(stale.ok, false);
  const fresh = await call({ op: 'simulate', rule });
  assert.deepEqual(fresh.report.conflictingKeys.sort(), ['ABC-1', 'ABC-2']);
  assert.doesNotMatch(JSON.stringify(fresh), /SECRET|ABC-8/);
  const replacement = await call({ op: 'simulate', rule: { ...LEDGER_SYNC, team: 'Platform' } });
  assert.deepEqual(replacement.report.conflictingKeys, []);
});

test('titles without matches need no component lookup even with active rules', async () => {
  const { jira, approve, call } = setup();
  await approve(LEDGER_SYNC);
  jira.paths.length = 0;
  assert.equal((await call({ op: 'check', key: 'ABC-3', team: 'Platform' })).verdict, 'untested');
  assert.equal((await call({ op: 'suggest', title: 'Kernel panic' })).source, 'none');
  assert.equal(jira.paths.some(path => path.endsWith('/components')), false);
});
