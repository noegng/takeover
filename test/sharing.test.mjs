// Two people, one Jira site, one app store: shared tests, persistence, restricted tickets, Rovo and revoked access.
// Offline: each person gets a GET-only fake Jira that applies their own permissions to the same tickets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs'; // blocks network access
import { createProject } from '../src/project.mjs';
import { createRovoCheck } from '../src/rovo.mjs';

const PROJECT = { id: '100', key: 'ABC' };
const contextOf = (who) => ({ extension: { project: { ...PROJECT } }, accountId: `id-${who}` });
const TEAMS = ['Payments', 'Platform', 'Ledger'];

const reply = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => structuredClone(body) });
const item = (fromString, toString) => ({ field: 'Component', fieldId: 'components', fieldtype: 'jira', fromString, toString });

function routed(key, summary, team, updated) {
  return {
    body: { id: `1${key.split('-')[1]}`, key, fields: { summary, created: '2026-03-01T09:00:00.000+0000', updated, project: { id: PROJECT.id, key: 'ABC' }, components: [{ id: '1', name: team }] } },
    histories: [{ created: '2026-03-02T09:00:00.000+0000', items: [item(null, team)] }],
  };
}

/** The site: one set of tickets; who can open what is per person and can change during a test. */
function site() {
  const issues = {
    'ABC-1': routed('ABC-1', 'Ledger sync drops refunds', 'Payments', '2026-03-09T00:00:00.000+0000'),
    'ABC-2': routed('ABC-2', 'Ledger sync stalls on retries', 'Payments', '2026-03-08T00:00:00.000+0000'),
    'ABC-3': routed('ABC-3', 'Card payment declined', 'Payments', '2026-03-07T00:00:00.000+0000'),
    // Restricted by an issue security level: only Alice can open it.
    'ABC-8': routed('ABC-8', 'SECRET-TITLE ledger sync payroll', 'Payments', '2026-03-06T00:00:00.000+0000'),
  };
  // Both administer the project: governance has its own suite (governance.test.mjs).
  const access = { alice: { project: true, admin: true, hidden: new Set() }, bob: { project: true, admin: true, hidden: new Set(['ABC-8']) } };
  const requestAs = (who) => async (path) => {
    const me = access[who];
    const url = new URL(path, 'https://jira.invalid');
    if (!me.project) return reply(404, { errorMessages: ['SECRET-ERROR'] });
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: me.admin } } });
    if (url.pathname === '/rest/api/3/project/ABC') return reply(200, { id: PROJECT.id, key: 'ABC' });
    if (url.pathname === '/rest/api/3/project/ABC/components') return reply(200, TEAMS.map((name, id) => ({ id: String(id), name })));
    const visible = (key) => issues[key] && !me.hidden.has(key);
    if (url.pathname === '/rest/api/3/search/jql') {
      const found = Object.keys(issues).filter(visible).sort((a, b) => issues[b].body.fields.updated.localeCompare(issues[a].body.fields.updated));
      return reply(200, { issues: found.map((k) => issues[k].body), isLast: true });
    }
    const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
    if (!m) return reply(404);
    if (!visible(m[1])) return reply(404, { errorMessages: ['SECRET-ERROR'] });
    if (!m[2]) return reply(200, issues[m[1]].body);
    const h = issues[m[1]].histories;
    return reply(200, { startAt: 0, maxResults: 100, total: h.length, isLast: true, values: h });
  };
  return { issues, access, requestAs };
}

/** The app's key-value store, shared by every invocation and every person. */
function appStore() {
  const map = new Map();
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

function setup() {
  const jira = site();
  const store = appStore();
  let clock = Date.parse('2026-12-12T10:00:00.000Z');
  const now = () => new Date((clock += 1000));
  // A fresh backend per call: nothing may survive in memory between invocations, only in the store.
  const as = (who) => (payload) => createProject({ request: jira.requestAs(who), store, now })({ payload, context: contextOf(who) });
  const rovoAs = (who) => {
    const request = jira.requestAs(who);
    return (input) => createRovoCheck(createProject({ request, store, now }), request)(input, { accountId: `id-${who}` });
  };
  return { jira, store, alice: as('alice'), bob: as('bob'), rovoAs };
}

async function saveTest(call, key, team, reason) {
  const { ticket } = await call({ op: 'inspect', key });
  const out = await call({ op: 'save', key, team, reason, revision: ticket.revision });
  assert.equal(out.ok, true, out.error);
  return out;
}

const noSecret = (value) => assert.doesNotMatch(JSON.stringify(value), /SECRET|ABC-8|payroll/);

test('a test Alice saves is what Bob finds in a later invocation: list, inspect, check and routing', async () => {
  const { alice, bob } = setup();
  const { tests: [{ actor }] } = await saveTest(alice, 'ABC-1', 'Ledger', 'Ledger owns the sync');
  assert.match(actor, /^Member [0-9a-f]{6}$/);
  const expected = { key: 'ABC-1', team: 'Ledger', reason: 'Ledger owns the sync', at: '2026-12-12T10:00:01.000Z', actor };
  assert.deepEqual((await bob({ op: 'list' })).tests, [expected]);
  assert.deepEqual((await bob({ op: 'inspect', key: 'ABC-1' })).tests, [expected]);
  assert.equal((await bob({ op: 'check', key: 'ABC-1', team: 'Payments' })).verdict, 'blocked');
  const routing = await bob({ op: 'routing' });
  assert.deepEqual(routing.corrections.map((c) => [c.key, c.from, c.to]), [['ABC-1', 'Payments', 'Ledger']]);
});

test('Bob cannot overwrite Alice\'s test from a stale view; he must reload and see hers first', async () => {
  const { alice, bob, store } = setup();
  const before = (await bob({ op: 'inspect', key: 'ABC-1' })).ticket.revision;
  await saveTest(alice, 'ABC-1', 'Ledger', 'Ledger owns the sync');
  const stale = await bob({ op: 'save', key: 'ABC-1', team: 'Platform', reason: 'mine', revision: before });
  assert.match(stale.error, /changed\. Reload/);
  assert.equal(store.map.get('test:100:ABC-1').team, 'Ledger');
  const reloaded = await bob({ op: 'inspect', key: 'ABC-1' });
  assert.equal(reloaded.tests[0].reason, 'Ledger owns the sync');
  assert.equal((await bob({ op: 'save', key: 'ABC-1', team: 'Platform', reason: 'mine', revision: reloaded.ticket.revision })).ok, true);
});

test('a decision on a rule is shared: Alice rejects, Bob reads it in the history', async () => {
  const { alice, bob } = setup();
  const rule = { term: 'card payment', team: 'Payments' };
  const { revision } = await alice({ op: 'simulate', rule });
  assert.equal((await alice({ op: 'decide', rule, choice: 'reject', reason: 'Too narrow', revision })).ok, true);
  const { history } = await bob({ op: 'routing' });
  assert.deepEqual(history.map((h) => [h.choice, h.reason, h.rule.term]), [['reject', 'Too narrow', 'card payment']]);
});

test('Alice\'s test on a restricted ticket stays invisible to Bob, everywhere', async () => {
  const { alice, bob, rovoAs } = setup();
  await saveTest(alice, 'ABC-8', 'Ledger', 'SECRET-REASON');
  const outputs = [
    await bob({ op: 'list' }),
    await bob({ op: 'inspect', key: 'ABC-8' }),
    await bob({ op: 'check', key: 'ABC-8', team: 'Ledger' }),
    await bob({ op: 'routing' }),
    await bob({ op: 'simulate', rule: { term: 'ledger sync', team: 'Payments' } }),
    await rovoAs('bob')({ issueKey: 'ABC-8', team: 'Ledger' }),
  ];
  assert.deepEqual(outputs[0].tests, []);
  assert.deepEqual(outputs[1], { ok: false, error: 'Ticket not found or not accessible.' });
  assert.equal(outputs[2].verdict, undefined);
  assert.match(outputs[5], /^CHECK REFUSED: Ticket not found or not accessible/);
  for (const out of outputs) noSecret(out);
  assert.equal((await alice({ op: 'list' })).tests[0].key, 'ABC-8');
});

test('Bob cannot approve a rule while a shared test sits on a ticket he cannot open', async () => {
  const { alice, bob, store } = setup();
  // Alice keeps her restricted ticket with Payments, which a "ledger sync → Ledger" rule would contradict.
  await saveTest(alice, 'ABC-8', 'Payments', 'SECRET-REASON');
  const rule = { term: 'ledger sync', team: 'Ledger' };
  assert.match((await alice({ op: 'decide', rule, choice: 'approve', reason: 'ok', revision: (await alice({ op: 'simulate', rule })).revision })).error, /contradicts 1 shared test/);
  const measured = await bob({ op: 'simulate', rule });
  assert.equal(measured.ok, true, measured.error);
  noSecret(measured);
  assert.match(measured.report.blockers.join(' '), /cannot open/);
  const approve = await bob({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision: measured.revision });
  assert.match(approve.error, /blocked/);
  noSecret(approve);
  assert.deepEqual(store.writes.filter((k) => k.startsWith('decision:')), []);
  // Rejecting stays possible: it changes nothing an approval would.
  assert.equal((await bob({ op: 'decide', rule, choice: 'reject', reason: '', revision: measured.revision })).ok, true);
});

test('revoked access to a ticket hides its test; restored access shows it again, unchanged', async () => {
  const { jira, alice, rovoAs } = setup();
  await saveTest(alice, 'ABC-1', 'Ledger', 'Ledger owns the sync');
  jira.access.alice.hidden.add('ABC-1');
  assert.deepEqual((await alice({ op: 'list' })).tests, []);
  assert.equal((await alice({ op: 'check', key: 'ABC-1', team: 'Ledger' })).ok, false);
  assert.equal((await alice({ op: 'routing' })).tests.length, 0);
  assert.match(await rovoAs('alice')({ issueKey: 'ABC-1', team: 'Ledger' }), /^CHECK REFUSED/);
  jira.access.alice.hidden.delete('ABC-1');
  assert.deepEqual((await alice({ op: 'list' })).tests.map((t) => [t.key, t.team]), [['ABC-1', 'Ledger']]);
  assert.match(await rovoAs('alice')({ issueKey: 'ABC-1', team: 'Ledger' }), /^VERDICT: PASS/);
});

test('revoked access to the project refuses every operation and writes nothing', async () => {
  const { jira, store, alice, bob, rovoAs } = setup();
  await saveTest(alice, 'ABC-1', 'Ledger', 'SECRET-REASON');
  const { revision } = (await bob({ op: 'inspect', key: 'ABC-1' })).ticket;
  const writes = store.writes.length;
  jira.access.bob.project = false;
  const rule = { term: 'ledger sync', team: 'Ledger' };
  for (const payload of [
    { op: 'list' }, { op: 'routing' }, { op: 'inspect', key: 'ABC-1' }, { op: 'check', key: 'ABC-1', team: 'Ledger' },
    { op: 'save', key: 'ABC-1', team: 'Platform', reason: 'r', revision }, { op: 'simulate', rule },
    { op: 'decide', rule, choice: 'reject', reason: '', revision: 'x' },
  ]) {
    const out = await bob(payload);
    assert.deepEqual(out, { ok: false, error: 'Project not found or not accessible.' }, payload.op);
  }
  const rovo = await rovoAs('bob')({ issueKey: 'ABC-1', team: 'Ledger' });
  assert.match(rovo, /^CHECK REFUSED/);
  noSecret(rovo);
  assert.equal(store.writes.length, writes);
});

test('Rovo gives each person the verdict their own Jira access allows, from the shared test', async () => {
  const { alice, rovoAs } = setup();
  await saveTest(alice, 'ABC-1', 'Ledger', 'Ledger owns the sync');
  await saveTest(alice, 'ABC-8', 'Ledger', 'SECRET-REASON');
  assert.equal(await rovoAs('bob')({ issueKey: 'ABC-1', team: 'Payments' }), 'VERDICT: BLOCKED. Team "Payments" for ABC-1 is blocked: it does not match the team decision.');
  assert.equal(await rovoAs('bob')({ issueKey: 'ABC-3', team: 'Payments' }), 'VERDICT: UNTESTED. Team "Payments" for ABC-3 is untested: no team decision covers this ticket yet.');
  assert.match(await rovoAs('alice')({ issueKey: 'ABC-8', team: 'Ledger' }), /^VERDICT: PASS/);
  assert.match(await rovoAs('bob')({ issueKey: 'ABC-8', team: 'Ledger' }), /^CHECK REFUSED/);
  // A Rovo context that names the project with a forged id is re-checked against Jira.
  const forged = await rovoAs('bob')({ issueKey: 'ABC-1', team: 'Ledger', context: { jira: { projectKey: 'ABC', projectId: '999' } } });
  assert.match(forged, /^CHECK REFUSED: Project not found or not accessible/);
});
