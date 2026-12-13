// Supervision loop of a Jira project: pure pattern, rule and simulation, then the resolver ops with Jira and store fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import './helpers.mjs'; // blocks network access
import { corrections, recurringPatterns, ruleTerm, ruleText, simulate, titleTerms } from '../src/routing-loop.mjs';
import { createProject } from '../src/project.mjs';
import { createForgeDeps } from '../src/forge-adapter.mjs';

// ---- pure ----

const d = (key, title, jira) => ({ key, title, at: '2026-03-02T09:00:00.000+0000', jira });
const t = (key, team, at = '2026-12-01T09:00:00.000Z', reason = 'Ledger owns the sync job') => ({ key, team, reason, at });

const DECISIONS = [
  d('ABC-1', 'Refund loop stalls in ledger sync', 'Payments'),
  d('ABC-2', 'Ledger sync drops refunds', 'Payments'),
  d('ABC-3', 'Ledger sync timeout on retries', 'Payments'),
  d('ABC-4', 'Ledger sync dashboard', 'Ledger'),
  d('ABC-5', 'Card payment declined', 'Payments'),
  d('ABC-6', 'Ledger sync export to CSV', 'Platform'),
];

test('title terms keep words and adjacent pairs, without stop words or short words', () => {
  assert.deepEqual(titleTerms('Refund loop stalls in ledger sync'), ['refund', 'loop', 'stalls', 'ledger', 'sync', 'refund loop', 'loop stalls', 'ledger sync']);
  assert.deepEqual(titleTerms('stateStore of the KTable'), ['state', 'store', 'table', 'state store']);
});

test('a rule term is one word or one pair, normalised like titles', () => {
  assert.equal(ruleTerm('Ledger Sync'), 'ledger sync');
  assert.equal(ruleTerm('  ledger '), 'ledger');
  assert.equal(ruleTerm('the ledger'), 'ledger');
  for (const bad of ['', 'of', '12', 'ledger sync job', 'a b', null, 7]) assert.equal(ruleTerm(bad), null, String(bad));
});

test('a correction is a shared test that disagrees with the decision recorded in Jira', () => {
  const tests = [t('ABC-2', 'Ledger', '2026-12-02T00:00:00Z'), t('ABC-1', 'Ledger', '2026-12-01T00:00:00Z'), t('ABC-4', 'Ledger'), t('ZZZ-1', 'Ledger')];
  assert.deepEqual(corrections(DECISIONS, tests).map((c) => [c.key, c.from, c.to]), [['ABC-1', 'Payments', 'Ledger'], ['ABC-2', 'Payments', 'Ledger']]);
});

test('two corrections from the same Jira team to the same team with a shared term make a pattern', () => {
  const patterns = recurringPatterns(DECISIONS, [t('ABC-1', 'Ledger'), t('ABC-2', 'Ledger', '2026-12-02T00:00:00Z')]);
  assert.deepEqual(patterns, [{ from: 'Payments', to: 'Ledger', tickets: ['ABC-1', 'ABC-2'], terms: ['ledger sync', 'ledger', 'sync'] }]);
  assert.equal(ruleText({ term: 'ledger sync', team: 'Ledger' }), 'Route tickets whose title mentions “ledger sync” to Ledger.');
});

test('no pattern from a single correction, from different targets or without a shared term', () => {
  assert.deepEqual(recurringPatterns(DECISIONS, [t('ABC-1', 'Ledger')]), []);
  assert.deepEqual(recurringPatterns(DECISIONS, [t('ABC-1', 'Ledger'), t('ABC-2', 'Platform')]), []);
  assert.deepEqual(recurringPatterns([d('ABC-1', 'Alpha beta', 'Payments'), d('ABC-2', 'Gamma delta', 'Payments')], [t('ABC-1', 'Ledger'), t('ABC-2', 'Ledger')]), []);
});

test('simulation sorts outcomes against the reference: shared test first, else Jira', () => {
  const tests = [t('ABC-1', 'Ledger'), t('ABC-2', 'Ledger'), t('ABC-6', 'Platform', '2026-12-03T00:00:00Z', 'Export belongs to Platform')];
  const report = simulate({ term: 'ledger sync', team: 'Ledger' }, DECISIONS, tests);
  assert.deepEqual(report.examples.map((e) => [e.key, e.outcome, e.source]), [
    ['ABC-6', 'breaks-test', 'test'],
    ['ABC-3', 'breaks', 'jira'],
    ['ABC-1', 'fixes', 'test'],
    ['ABC-2', 'fixes', 'test'],
    ['ABC-4', 'agrees', 'jira'],
  ]);
  assert.deepEqual(report.counts, { fixes: 2, agrees: 1, breaks: 1, 'breaks-test': 1 });
  assert.equal(report.measured, 6, 'ABC-5 is measured but left out: the rule does not mention it');
  assert.deepEqual(report.blockers, ['The rule contradicts 1 shared test.']);
});

test('simulation blocks a rule that mentions nothing and names tests it could not measure', () => {
  const report = simulate({ term: 'kernel', team: 'Ledger' }, DECISIONS, [t('ABC-99', 'Ledger')]);
  assert.deepEqual(report.examples, []);
  assert.deepEqual(report.unmeasuredTests, ['ABC-99']);
  assert.equal(report.blockers.length, 2);
});

// ---- resolver ops with fakes ----

const PROJECT = { id: '100', key: 'ABC' };
const context = { extension: { project: { ...PROJECT } }, accountId: 'acct:reviewer-0001' };
const NOW = '2026-12-12T10:00:00.000Z';
const reply = (status, body = {}) => ({ status, json: async () => structuredClone(body) });
const item = (field, fromString, toString) => ({ field: field === 'components' ? 'Component' : field, fieldId: field, fieldtype: 'jira', fromString, toString });
const entry = (created, items) => ({ created, author: { displayName: 'SECRET-AUTHOR' }, items });

/** Issue with its current fields and changelog. `components` are the current ones. */
function issue(key, { summary, components, created = '2026-03-01T09:00:00.000+0000', updated = '2026-03-05T09:00:00.000+0000', histories = [], projectId = PROJECT.id }) {
  return {
    body: { id: `1${key.split('-')[1]}`, key, fields: { summary, created, updated, project: { id: projectId, key: 'ABC' }, components: components.map((name, i) => ({ id: String(i), name })), description: 'SECRET-DESCRIPTION' } },
    histories,
  };
}
const routed = (key, title, team, extra = {}) => issue(key, {
  summary: title, components: [team], histories: [entry('2026-03-02T09:00:00.000+0000', [item('components', null, team)])], ...extra,
});

function corpus() {
  return {
    'ABC-1': routed('ABC-1', 'Refund loop stalls in ledger sync', 'Payments', { updated: '2026-03-09T00:00:00.000+0000' }),
    'ABC-2': routed('ABC-2', 'Ledger sync drops refunds', 'Payments', { updated: '2026-03-08T00:00:00.000+0000' }),
    'ABC-3': routed('ABC-3', 'Ledger sync timeout on retries', 'Payments', { updated: '2026-03-07T00:00:00.000+0000' }),
    'ABC-4': routed('ABC-4', 'Ledger sync dashboard', 'Ledger', { updated: '2026-03-06T00:00:00.000+0000' }),
    'ABC-5': routed('ABC-5', 'Card payment declined', 'Payments'),
    // Created with Platform; the title was renamed later: the decision used the creation title.
    'ABC-7': issue('ABC-7', { summary: 'Ledger sync export to CSV files', components: ['Platform'], histories: [entry('2026-03-04T00:00:00.000+0000', [item('summary', 'Ledger sync export', 'Ledger sync export to CSV files')])] }),
    // Several components at creation: no single decision.
    'ABC-9': issue('ABC-9', { summary: 'Ledger sync both', components: ['Payments', 'Ledger'] }),
    // Restricted: Jira never returns it to this user.
    'ABC-8': routed('ABC-8', 'SECRET ledger sync restricted', 'Payments'),
    // No component: only reachable through a shared test.
    'ABC-10': issue('ABC-10', { summary: 'Ledger sync audit', components: [] }),
  };
}

function fakeJira({ issues = corpus(), hidden = ['ABC-8'], components = ['Payments', 'Platform', 'Ledger'], respond } = {}) {
  const paths = [];
  const visible = (key) => issues[key] && !hidden.includes(key);
  const request = async (path) => {
    paths.push(path);
    const custom = respond?.(path);
    if (custom) return custom;
    const url = new URL(path, 'https://jira.invalid');
    let m;
    // The caller administers the project: governance has its own suite (governance.test.mjs).
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } });
    if (url.pathname === '/rest/api/3/project/ABC') return reply(200, { id: PROJECT.id, key: 'ABC' });
    if (url.pathname === '/rest/api/3/project/ABC/components') return reply(200, components.map((name, id) => ({ id: String(id), name })));
    if (url.pathname === '/rest/api/3/search/jql') {
      assert.equal(url.searchParams.get('jql'), 'project = "ABC" AND component is not EMPTY ORDER BY updated DESC');
      const max = Number(url.searchParams.get('maxResults'));
      const found = Object.keys(issues).filter((k) => visible(k) && issues[k].body.fields.components.length)
        .sort((a, b) => issues[b].body.fields.updated.localeCompare(issues[a].body.fields.updated) || a.localeCompare(b));
      return reply(200, { issues: found.slice(0, max).map((k) => issues[k].body), isLast: found.length <= max });
    }
    if ((m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/))) {
      const key = m[1];
      if (!visible(key)) return reply(404, { errorMessages: ['SECRET-ERROR'] });
      if (!m[2]) return reply(200, issues[key].body);
      const h = issues[key].histories;
      return reply(200, { startAt: 0, maxResults: 100, total: h.length, isLast: true, values: h });
    }
    return reply(404);
  };
  return { request, paths };
}

function fakeStore(data = {}) {
  const map = new Map(Object.entries(structuredClone(data)));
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

function setup({ jira, store } = {}) {
  const fake = fakeJira(jira);
  const kv = fakeStore(store);
  let clock = Date.parse(NOW);
  const call = createProject({ request: fake.request, store: kv, now: () => new Date((clock += 1000)) });
  return { jira: fake, store: kv, call: (payload) => call({ payload, context }) };
}

const TESTS = {
  'test:100:ABC-1': t('ABC-1', 'Ledger', '2026-12-01T00:00:00.000Z'),
  'test:100:ABC-2': t('ABC-2', 'Ledger', '2026-12-02T00:00:00.000Z'),
};

test('routing lists the decisions recorded in Jira for tickets the user can see, with the title known then', async () => {
  const { call, store, jira } = setup({ store: { 'test:100:ABC-8': t('ABC-8', 'Ledger') } });
  const out = await call({ op: 'routing' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.decisions.map((x) => [x.key, x.jira, x.source, x.title]), [
    ['ABC-1', 'Payments', 'change', 'Refund loop stalls in ledger sync'],
    ['ABC-2', 'Payments', 'change', 'Ledger sync drops refunds'],
    ['ABC-3', 'Payments', 'change', 'Ledger sync timeout on retries'],
    ['ABC-4', 'Ledger', 'change', 'Ledger sync dashboard'],
    ['ABC-5', 'Payments', 'change', 'Card payment declined'],
    ['ABC-7', 'Platform', 'creation', 'Ledger sync export'],
  ]);
  assert.equal(out.excluded, 1, 'ABC-9 has two components and no recorded choice');
  assert.equal(out.scanned, 7);
  assert.equal(out.truncated, false);
  assert.deepEqual(out.teams, ['Payments', 'Platform', 'Ledger']);
  assert.deepEqual(out.tests, [], 'the test on the restricted ABC-8 stays hidden');
  assert.deepEqual(out.patterns, []);
  assert.deepEqual(store.writes, []);
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
  assert.ok(jira.paths.every((p) => p.startsWith('/rest/api/3/')));
});

test('the measured decision is the component Jira holds after its last component change, never an undone one', async () => {
  const issues = {
    ...corpus(),
    // Created in Ledger; Payments added by mistake, then removed: Jira holds Ledger.
    'ABC-11': issue('ABC-11', { summary: 'Ledger sync retry queue', components: ['Ledger'], histories: [
      entry('2026-03-02T09:00:00.000+0000', [item('components', null, 'Payments')]),
      entry('2026-03-03T09:00:00.000+0000', [item('components', 'Payments', null)]),
    ] }),
    // Created in Ledger, Payments added: Jira holds both, no single decision.
    'ABC-12': issue('ABC-12', { summary: 'Ledger sync for card refunds', components: ['Ledger', 'Payments'], histories: [
      entry('2026-03-02T09:00:00.000+0000', [item('components', null, 'Payments')]),
    ] }),
  };
  const { call } = setup({ jira: { issues } });
  const routing = await call({ op: 'routing' });
  assert.deepEqual(routing.decisions.filter((x) => x.key === 'ABC-11' || x.key === 'ABC-12').map((x) => [x.key, x.jira, x.at]),
    [['ABC-11', 'Ledger', '2026-03-03T09:00:00.000+0000']]);
  assert.equal(routing.excluded, 2, 'ABC-9 and ABC-12 hold two components');
  const { report } = await call({ op: 'simulate', rule: { term: 'ledger sync', team: 'Ledger' } });
  assert.equal(report.examples.find((e) => e.key === 'ABC-11').outcome, 'agrees');
  assert.equal(report.examples.find((e) => e.key === 'ABC-12'), undefined);
});

test('every Jira path the loop requests passes the Forge adapter allow-list', async () => {
  const { call, jira } = setup({ store: { ...TESTS, 'test:100:ABC-10': t('ABC-10', 'Ledger') } });
  await call({ op: 'routing' });
  await call({ op: 'simulate', rule: { term: 'ledger sync', team: 'Ledger' } });
  const forwarded = [];
  const api = { asUser: () => ({ requestJira: async (route) => { forwarded.push(route); return reply(200); } }) };
  const { requestJira } = createForgeDeps({ api, assumeTrustedRoute: (p) => p, chat: async () => ({}) });
  for (const path of new Set(jira.paths)) await requestJira(path);
  assert.ok(jira.paths.some((p) => p.startsWith('/rest/api/3/search/jql?')));
  await assert.rejects(requestJira('/rest/api/3/search/jql?jql=x&fields=summary&maxResults=50&expand=changelog'), /refusing/);
});

test('a quick correction saved with the listed revision feeds the pattern and the existing check', async () => {
  const { call } = setup({ store: { 'test:100:ABC-1': TESTS['test:100:ABC-1'] } });
  const first = await call({ op: 'routing' });
  const abc2 = first.decisions.find((x) => x.key === 'ABC-2');
  const saved = await call({ op: 'save', key: 'ABC-2', team: 'Ledger', reason: 'Ledger owns the sync job', revision: abc2.revision });
  assert.equal(saved.ok, true, saved.error);
  const after = await call({ op: 'routing' });
  assert.deepEqual(after.corrections.map((c) => c.key), ['ABC-1', 'ABC-2']);
  assert.deepEqual(after.patterns, [{ from: 'Payments', to: 'Ledger', tickets: ['ABC-1', 'ABC-2'], terms: ['ledger sync', 'ledger', 'sync'] }]);
  assert.equal(after.decisions.find((x) => x.key === 'ABC-2').test.team, 'Ledger');
  // The check behind "Test this proposal" and the Rovo action now consults the saved test.
  assert.equal((await call({ op: 'check', key: 'ABC-2', team: 'Payments' })).verdict, 'blocked');
  assert.equal((await call({ op: 'check', key: 'ABC-2', team: 'Ledger' })).verdict, 'pass');
});

test('simulate measures the rule on the historical titles and returns a revision; it writes nothing', async () => {
  const { call, store } = setup({ store: { ...TESTS, 'test:100:ABC-7': t('ABC-7', 'Platform', '2026-12-03T00:00:00.000Z', 'Exports are Platform') } });
  const out = await call({ op: 'simulate', rule: { term: 'Ledger Sync', team: 'Ledger' } });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.report.rule, { term: 'ledger sync', team: 'Ledger' });
  assert.deepEqual(out.report.examples.map((e) => [e.key, e.outcome]), [['ABC-7', 'breaks-test'], ['ABC-3', 'breaks'], ['ABC-1', 'fixes'], ['ABC-2', 'fixes'], ['ABC-4', 'agrees']]);
  assert.equal(out.report.measured, 6);
  assert.equal(typeof out.revision, 'string');
  assert.deepEqual(store.writes, []);
});

test('simulate refuses a vague term or a component outside the project', async () => {
  const { call } = setup();
  assert.equal((await call({ op: 'simulate', rule: { term: 'ledger sync job', team: 'Ledger' } })).ok, false);
  assert.equal((await call({ op: 'simulate', rule: { term: 'ledger', team: 'Streams' } })).ok, false);
  assert.equal((await call({ op: 'simulate' })).ok, false);
});

test('a shared test without a component in Jira is still measured from its title', async () => {
  const { call } = setup({ store: { 'test:100:ABC-10': t('ABC-10', 'Ledger') } });
  const out = await call({ op: 'simulate', rule: { term: 'ledger sync', team: 'Ledger' } });
  assert.deepEqual(out.report.examples.find((e) => e.key === 'ABC-10'), { key: 'ABC-10', title: 'Ledger sync audit', at: null, jira: null, reference: 'Ledger', source: 'test', outcome: 'fixes' });
  assert.deepEqual(out.report.unmeasuredTests, []);
});

test('approval is refused while the rule contradicts a shared test, and reject is recorded', async () => {
  const { call, store } = setup({ store: { ...TESTS, 'test:100:ABC-7': t('ABC-7', 'Platform') } });
  const rule = { term: 'ledger sync', team: 'Ledger' };
  const { revision } = await call({ op: 'simulate', rule });
  const approve = await call({ op: 'decide', rule, choice: 'approve', reason: 'ok', revision });
  assert.equal(approve.ok, false);
  assert.match(approve.error, /blocked.*1 shared test/);
  assert.equal(store.writes.length, 0);
  const reject = await call({ op: 'decide', rule, choice: 'reject', reason: '', revision });
  assert.equal(reject.ok, true, reject.error);
  assert.equal(reject.history.length, 1);
  assert.equal(reject.history[0].choice, 'reject');
  assert.equal(reject.history[0].text, 'Route tickets whose title mentions “ledger sync” to Ledger.');
  assert.deepEqual(reject.history[0].counts, { fixes: 2, agrees: 1, breaks: 1, 'breaks-test': 1 });
  assert.match(store.writes[0], /^decision:100:/);
});

test('approval with broken Jira decisions needs a reason and a current measure', async () => {
  const { call, store } = setup({ store: TESTS });
  const rule = { term: 'ledger sync', team: 'Ledger' };
  const { report, revision } = await call({ op: 'simulate', rule });
  assert.deepEqual(report.blockers, []);
  assert.equal(report.counts.breaks, 2, 'ABC-3 and ABC-7');
  assert.match((await call({ op: 'decide', rule, choice: 'approve', reason: ' ', revision })).error, /Explain why changing 2 decisions/);
  assert.match((await call({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision: 'stale' })).error, /Measure the rule again/);
  // A new shared test changes the measure: the earlier revision no longer approves anything.
  await store.set('test:100:ABC-3', t('ABC-3', 'Ledger'));
  assert.match((await call({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision })).error, /Measure the rule again/);
  const fresh = await call({ op: 'simulate', rule });
  const ok = await call({ op: 'decide', rule, choice: 'approve', reason: 'Sync belongs to Ledger', revision: fresh.revision });
  assert.equal(ok.ok, true, ok.error);
  const listed = await call({ op: 'routing' });
  assert.deepEqual(listed.history.map((h) => h.choice), ['approve']);
  // Approval records the team's decision only: no test, no Jira write.
  assert.deepEqual(store.writes.filter((k) => k.startsWith('test:')), ['test:100:ABC-3']);
});

test('decisions and tests of another project never enter the loop', async () => {
  const issues = corpus();
  issues['ABC-11'] = routed('ABC-11', 'Ledger sync foreign', 'Payments', { projectId: '555' });
  const { call } = setup({ jira: { issues }, store: { ...TESTS, 'test:555:ABC-4': t('ABC-4', 'Payments'), 'decision:555:x': { choice: 'approve' } } });
  const out = await call({ op: 'routing' });
  assert.equal(out.decisions.some((x) => x.key === 'ABC-11'), false);
  assert.deepEqual(out.tests.map((x) => x.key), ['ABC-2', 'ABC-1']);
  assert.deepEqual(out.history, []);
});

test('a refused search or a malformed answer is a short refusal', async () => {
  const refused = setup({ jira: { respond: (p) => (p.startsWith('/rest/api/3/search') ? reply(403) : undefined) } });
  assert.deepEqual(await refused.call({ op: 'routing' }), { ok: false, error: 'Project tickets are not accessible.' });
  const odd = setup({ jira: { respond: (p) => (p.startsWith('/rest/api/3/search') ? reply(200, { issues: [{ key: 'ABC-1' }] }) : undefined) } });
  assert.deepEqual(await odd.call({ op: 'routing' }), { ok: false, error: 'Jira sent an unexpected answer.' });
});

test('the loop module calls no model and no network', async () => {
  const source = await readFile(new URL('../src/routing-loop.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /import|fetch\(|@forge|chat/);
});

test('only tickets mentioning the proposed phrase support the pattern', () => {
  const tests = ['ABC-1', 'ABC-2', 'ABC-5'].map(key => t(key, 'Ledger'));
  const [pattern] = recurringPatterns(DECISIONS, tests);
  assert.deepEqual(pattern.tickets, ['ABC-1', 'ABC-2']);
});
