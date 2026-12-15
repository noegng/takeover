// Supervision loop of a Jira project, run end to end against the real `project` resolver module with a fake Jira
// and a fake store: no Forge, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountLoop, quickReasons } from './project-loop.ts';

type Payload = Record<string, unknown>;
type Fake = { type: string; target?: unknown; preventDefault?: () => void; repeat?: boolean; key?: string };
type Project = (req: { payload: unknown; context: unknown }) => Promise<Record<string, unknown>>;

const { createProject } = (await import(new URL('../../../src/project.mjs', import.meta.url).href)) as {
  createProject: (deps: { request: (path: string) => Promise<unknown>; store: unknown; now?: () => Date }) => Project;
};

const PROJECT = { id: '100', key: 'ABC' };
const reply = (status: number, body: unknown = {}) => ({ status, json: async () => structuredClone(body) });
const item = (field: string, fromString: string | null, toString: string | null) => ({ field: field === 'components' ? 'Component' : field, fieldId: field, fieldtype: 'jira', fromString, toString });
const routed = (n: number, summary: string, team: string, updated: string) => ({
  body: { id: `1${n}`, key: `ABC-${n}`, fields: { summary, created: '2026-03-01T09:00:00.000+0000', updated, project: { id: '100' }, components: [{ name: team }] } },
  histories: [{ created: '2026-03-02T09:00:00.000+0000', items: [item('components', null, team)] }],
});
const ISSUES: Record<string, ReturnType<typeof routed>> = {
  'ABC-1': routed(1, 'Refund loop stalls in ledger sync', 'Payments', '2026-03-09T00:00:00.000+0000'),
  'ABC-2': routed(2, 'Ledger sync drops refunds', 'Payments', '2026-03-08T00:00:00.000+0000'),
  'ABC-3': routed(3, 'Ledger sync timeout on retries', 'Payments', '2026-03-07T00:00:00.000+0000'),
  'ABC-4': routed(4, 'Ledger sync dashboard', 'Ledger', '2026-03-06T00:00:00.000+0000'),
  'ABC-5': routed(5, 'Card payment declined', 'Payments', '2026-03-05T00:00:00.000+0000'),
};

/** The real backend behind a Jira double. `seen` lists every path it was asked for. */
function backend(options: { components?: string[]; rules?: Active[]; admin?: boolean } = {}) {
  const seen: string[] = [];
  const request = async (path: string) => {
    seen.push(path);
    const url = new URL(path, 'https://jira.invalid');
    if (url.pathname === '/rest/api/3/project/ABC') return reply(200, PROJECT);
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { havePermission: options.admin ?? true } } });
    if (url.pathname === '/rest/api/3/project/ABC/components') return reply(200, (options.components ?? ['Payments', 'Platform', 'Ledger']).map((name) => ({ name })));
    if (url.pathname === '/rest/api/3/search/jql') return reply(200, { issues: Object.values(ISSUES).map((i) => i.body), isLast: true });
    const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
    const found = m ? ISSUES[m[1]!] : undefined;
    if (!found) return reply(404);
    return m![2] ? reply(200, { startAt: 0, total: found.histories.length, isLast: true, values: found.histories }) : reply(200, found.body);
  };
  const map = new Map<string, unknown>();
  for (const rule of options.rules ?? []) map.set(`rule:${PROJECT.id}:${rule.id}`, rule);
  const store = {
    map,
    get: async (k: string) => structuredClone(map.get(k)),
    set: async (k: string, v: unknown) => { map.set(k, structuredClone(v)); },
    delete: async (k: string) => { map.delete(k); },
    query: async ({ prefix }: { prefix: string }) => ({ results: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, value: structuredClone(map.get(key)) })) }),
  };
  let clock = Date.parse('2026-12-12T10:00:00Z');
  const project = createProject({ request, store, now: () => new Date((clock += 1000)) });
  return { seen, store, call: (payload: Payload) => project({ payload, context: { accountId: '557058:reviewer-1', extension: { project: PROJECT } } }) };
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');


/** The invoke a mount passed to the page, with what it recorded. */
type Connection = { calls: Payload[]; pending: Set<Promise<unknown>>; tracked: (p: Payload) => Promise<unknown> };

/** `again`: mount a second time on the same invoke, as the app does after leaving the page and coming back. */
function mount(invoke: (p: Payload) => Promise<unknown>, options?: { sample?: boolean; again?: Connection }) {
  const calls: Payload[] = options?.again?.calls ?? [];
  const listeners: { type: string; fn: (e: Fake) => void }[] = [];
  const focused: string[] = [];
  const parts = new Map<string, string>();
  let frame = '';
  const region = {
    get innerHTML() { return frame.replace(/<div data-loop="([^"]+)"><\/div>/g, (_, n: string) => parts.get(n) ?? ''); },
    set innerHTML(html: string) { frame = html; parts.clear(); },
    addEventListener(type: string, fn: (e: Fake) => void) { listeners.push({ type, fn }); },
    querySelector(selector: string) {
      const name = /^\[data-loop="([^"]+)"\]$/.exec(selector)?.[1];
      if (name) return { set innerHTML(html: string) { parts.set(name, html); }, get innerHTML() { return parts.get(name) ?? ''; } };
      if (selector === '.loop-rule-text') return { set textContent(_: string) { /* the next draw repaints it */ } };
      return { focus: () => { focused.push(selector); } };
    },
  };
  const fire = (e: Fake) => { for (const l of listeners.filter((l) => l.type === e.type)) l.fn(e); };
  const el = (selectors: string[], props: Record<string, unknown>) => {
    const node: Record<string, unknown> = { dataset: {}, ...props };
    node.closest = (s: string) => (selectors.includes(s) ? node : null);
    return node;
  };
  let changed = 0;
  // Wait for the actual resolver, including Web Crypto and any follow-up checks.
  const pending = options?.again?.pending ?? new Set<Promise<unknown>>();
  const tracked = options?.again?.tracked ?? ((p: Payload) => {
    calls.push(p);
    const task = invoke(p);
    pending.add(task);
    return task.finally(() => pending.delete(task));
  });
  async function settle() {
    do {
      await Promise.allSettled([...pending]);
      await new Promise<void>(resolve => setImmediate(resolve));
    } while (pending.size);
  }
  mountLoop(region as unknown as HTMLElement, tracked, 'ABC', () => { changed += 1; }, options);
  return {
    calls, pending, tracked, focused, settle, changed: () => changed,
    html: () => region.innerHTML,
    read: () => text(region.innerHTML),
    click: (act: string, data: Record<string, string> = {}) => fire({ type: 'click', target: el(['[data-act]'], { dataset: { act, ...data } }) }),
    type: (name: string, value: string) => fire({ type: 'input', target: el([], { name, value }) }),
    toggle: (open: boolean) => fire({ type: 'toggle', target: el(['details.loop-activity'], { open }) }),
    keydown: (act: string, repeat: boolean) => {
      let prevented = false;
      fire({ type: 'keydown', repeat, key: 'Enter', target: el(['[data-act]'], { dataset: { act } }), preventDefault: () => { prevented = true; } });
      return prevented;
    },
    submit: (form: string) => fire({ type: 'submit', target: el(['form[data-form]'], { dataset: { form } }), preventDefault: () => {} }),
  };
}

async function correct(ui: ReturnType<typeof mount>, key: string, team: string, reason: string) {
  ui.click('loop-correct', { key });
  ui.type('loop-team', team);
  ui.type('loop-reason', reason);
  ui.submit('loop-save');
  await ui.settle();
}

test('end to end with doubles: decisions, quick corrections, pattern, measured rule, then a human decision', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  assert.deepEqual(ui.calls, [{ op: 'routing' }]);
  assert.match(ui.read(), /5 decisions read from Jira with your permissions/);
  assert.match(ui.read(), /To review 5/);
  assert.match(ui.read(), /No recurring pattern yet/);
  assert.match(ui.read(), /No model runs on this page and nothing is written to Jira/);

  // Quick correction: the existing check now blocks Jira's team and passes the saved one.
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  assert.deepEqual(ui.calls.filter((c) => c.op === 'check'), [{ op: 'check', key: 'ABC-1', team: 'Payments' }, { op: 'check', key: 'ABC-1', team: 'Ledger' }]);
  assert.match(ui.read(), /existing check, used by “Test this proposal” and the Rovo action, now answers: Blocked · Payments for ABC-1 · Jira’s earlier choice, now refused by this test Pass · Ledger for ABC-1/);
  assert.equal(ui.changed(), 1);
  assert.ok(ui.focused.includes('#lp-check'));

  // A quick reason chip reuses the team's earlier reason.
  ui.click('loop-correct', { key: 'ABC-2' });
  ui.type('loop-team', 'Ledger');
  assert.match(ui.html(), /data-reason="Ledger owns the sync job"/);
  ui.click('loop-reason', { reason: 'Ledger owns the sync job' });
  ui.submit('loop-save');
  await ui.settle();

  // Two corrections Payments → Ledger whose titles share "ledger sync": a readable rule is proposed.
  assert.match(ui.read(), /Shared tests for ABC-1, ABC-2 specify Ledger instead of Payments\. Their titles share “ledger sync”/);
  assert.match(ui.read(), /Route tickets whose title mentions “ledger sync” to Ledger\./);
  assert.match(ui.read(), /fixed template\. No model wrote it/);

  ui.submit('loop-rule');
  await ui.settle();
  assert.deepEqual(ui.calls.at(-1), { op: 'simulate', rule: { term: 'ledger sync', team: 'Ledger' } });
  const report = ui.read();
  assert.match(report, /Deterministic simulation · the rule’s words applied to 5 titles as Jira knew them\. Not an agent’s answer: no model ran\./);
  assert.match(report, /mentions 4 of 5 decisions\. It fixes 2 , already agrees with 1 , changes 1 decision recorded in Jira and contradicts 0 shared tests/);
  assert.match(report, /ABC-3 Ledger sync timeout on retries Payments Payments Jira Changes Jira’s decision/);

  // Approval that changes a Jira decision needs a reason; nothing is sent without it.
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0);
  assert.match(ui.read(), /Explain why changing 1 decision recorded in Jira is acceptable/);
  ui.type('loop-decision-reason', 'ABC-3 is a sync timeout, Ledger owns it');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 1);
  assert.match(ui.read(), /Approved: Route tickets whose title mentions “ledger sync” to Ledger\. Recorded for ABC\./);
  assert.match(ui.read(), /Rule decisions in ABC Approved · 12 Dec 2026/);
  assert.equal([...api.store.map.keys()].filter((k) => k.startsWith('decision:100:')).length, 1);
  // Only reads reached Jira: the double has no write route and the backend only builds GET paths.
  assert.ok(api.seen.every((p) => p.startsWith('/rest/api/3/')));
});

test('a rule that contradicts a shared test cannot be approved from the page', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  await correct(ui, 'ABC-2', 'Ledger', 'Ledger owns the sync job');
  await correct(ui, 'ABC-4', 'Platform', 'Dashboards are Platform');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Approval is blocked\. The rule contradicts 1 shared test\./);
  assert.match(ui.html(), /id="lp-approve" data-act="loop-decide" data-choice="approve" aria-disabled="true"/);
  ui.type('loop-decision-reason', 'Try anyway');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0);
  ui.click('loop-decide', { choice: 'reject' });
  await ui.settle();
  assert.match(ui.read(), /Rejected: Route tickets/);
});

test('editing the rule after a measure drops the measure, so a decision never uses a stale one', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  ui.type('loop-term', 'refund');
  ui.type('loop-rule-team', 'Ledger');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Deterministic simulation/);
  ui.type('loop-term', 'ledger');
  assert.doesNotMatch(ui.read(), /Deterministic simulation/);
  assert.doesNotMatch(ui.html(), /data-act="loop-decide"/);
});

test('a malformed or refused reply renders no decision and no fabricated rule', async () => {
  for (const answer of [{ ok: true, decisions: 'x' }, { ok: false, error: 'Project tickets are not accessible.' }, null]) {
    const ui = mount(async () => answer);
    await ui.settle();
    assert.match(ui.read(), /Decisions could not be read/);
    assert.doesNotMatch(ui.html(), /loop-row|Proposed rule/);
  }
});

test('quick reasons: pattern sentence first, then the team’s earlier reasons, then a plain sentence', () => {
  const d = { key: 'ABC-3', title: 'Ledger sync timeout', at: null, jira: 'Payments', source: 'change' as const, revision: 'r', test: null };
  const data = {
    teams: ['Payments', 'Ledger'], scanned: 2, limit: 50, truncated: false, excluded: 0, history: [],
    patterns: [{ from: 'Payments', to: 'Ledger', tickets: ['ABC-1', 'ABC-2'], terms: ['ledger sync'] }],
    decisions: [d, { ...d, key: 'ABC-1', test: { key: 'ABC-1', team: 'Ledger', reason: 'Sync jobs are Ledger', at: '2026-12-01T00:00:00Z' } }],
  };
  assert.deepEqual(quickReasons(data, d, 'Ledger'), ['Titles about “ledger sync” belong to Ledger.', 'Sync jobs are Ledger', 'Ledger owns this work, not Payments.']);
  assert.deepEqual(quickReasons(data, d, 'Payments'), ['Jira’s choice is right: Payments owns this work.']);
});

test('editing while the server measures discards the old report and keeps the new term', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  ui.type('loop-term', 'refund');
  ui.type('loop-rule-team', 'Ledger');
  ui.submit('loop-rule');
  ui.type('loop-term', 'ledger');
  await ui.settle();
  assert.doesNotMatch(ui.html(), /data-act="loop-decide"/);
  assert.match(ui.html(), /name="loop-term" value="ledger"/);
});

test('the rule picks its component from a radio group of chips, never a drop-down menu', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  assert.doesNotMatch(ui.html(), /<select|<datalist/);
  assert.match(ui.html(), /<fieldset class="loop-choices"><legend>Component<\/legend>/);
  for (const [i, t] of ['Payments', 'Platform', 'Ledger'].entries()) {
    assert.match(ui.html(), new RegExp(`<input type="radio" name="loop-rule-team" id="lp-rule-team-${i}" value="${t}">`));
  }
  ui.type('loop-term', 'refund');
  ui.type('loop-rule-team', 'Ledger');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.html(), /id="lp-rule-team-2" value="Ledger" checked>/);
  ui.type('loop-rule-team', 'Payments');
  assert.ok(ui.focused.includes('#lp-rule-team-0'), 'focus stays on the chip just chosen after the stale measure is dropped');
});

test('the words of a pattern are offered as buttons that fill the term and drop a stale measure', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  await correct(ui, 'ABC-2', 'Ledger', 'Ledger owns the sync job');
  const words = [...ui.html().matchAll(/data-act="loop-term" data-term="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(words.length >= 1, 'the pattern words are offered');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Deterministic simulation/);
  ui.click('loop-term', { term: 'refund' });
  assert.match(ui.html(), /name="loop-term" value="refund"/);
  assert.doesNotMatch(ui.read(), /Deterministic simulation/);
  assert.ok(ui.focused.includes('#lp-term'));
});

test('row actions name their ticket, and Cancel gives the focus back to the row that opened the form', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  assert.match(ui.html(), /data-act="loop-keep" data-key="ABC-1" aria-label="Jira is right for ABC-1"/);
  assert.match(ui.html(), /data-act="loop-correct" data-key="ABC-1" aria-label="Correct ABC-1"/);
  ui.click('loop-correct', { key: 'ABC-1' });
  ui.click('loop-cancel');
  assert.equal(ui.focused.at(-1), '[data-act="loop-correct"][data-key="ABC-1"]');
});

test('sample mode inside Jira: ShopFlow copy, tickets in order, and no claim about Jira or Rovo', async () => {
  const api = backend();
  const ui = mount(api.call, { sample: true });
  await ui.settle();
  assert.match(ui.read(), /Sample routing decisions/);
  assert.match(ui.read(), /Shared tests are simulated here\. Nothing connects to Jira or Rovo/);
  assert.doesNotMatch(ui.read(), /read from Jira with your permissions/);
  const keys = [...ui.html().matchAll(/data-key="(ABC-\d+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(keys)], ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4', 'ABC-5']);
});

// ── ROUTING-V2: approved rules become active, a title can be tried, a rule can be paused ─────────────────────────
type Active = { term: string; team: string; at: string; id: string };

async function measureLedgerSync(ui: ReturnType<typeof mount>) {
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  await correct(ui, 'ABC-2', 'Ledger', 'Ledger owns the sync job');
  ui.submit('loop-rule');
  await ui.settle();
}

test('a refresh that finds nothing new keeps the measure and the reason; a real change still asks to measure again', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  await measureLedgerSync(ui);
  ui.type('loop-decision-reason', 'ABC-3 is a sync timeout, Ledger owns it');
  ui.click('loop-refresh');
  await ui.settle();
  assert.doesNotMatch(ui.read(), /Measure the rule again/, 'nothing changed, so nothing is claimed');
  assert.match(ui.read(), /Ready for a decision/);
  assert.match(ui.html(), /ABC-3 is a sync timeout, Ledger owns it<\/textarea>/);
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(ui.read(), /Approved: Route tickets whose title mentions “ledger sync” to Ledger/, 'the kept measure is still current for the server');

  ui.submit('loop-rule');
  await ui.settle();
  // Someone saves a test from the ticket inspector: the measure above no longer describes the project.
  const { decisions } = (await api.call({ op: 'routing' })) as { decisions: { key: string; revision: string }[] };
  await api.call({ op: 'save', key: 'ABC-5', team: 'Platform', reason: 'Saved elsewhere', revision: decisions.find((d) => d.key === 'ABC-5')?.revision });
  ui.click('loop-refresh');
  await ui.settle();
  assert.match(ui.read(), /Decisions or shared tests changed\. Measure the rule again before deciding\./);
  assert.doesNotMatch(ui.read(), /Ready for a decision/);
});

test('before approving, the page says what the rule will do and that Jira is not written', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  await measureLedgerSync(ui);
  assert.match(ui.read(), /If you approve: new tickets whose title mentions “ledger sync” are recommended to Ledger in ABC\. Shared tests still come first\. Nothing is written to Jira\./);
  assert.match(ui.html(), /id="lp-approve"[^>]*aria-describedby="lp-effect"/);
  assert.doesNotMatch(ui.read(), /replaces the active rule/);
});

test('before approving, an active rule on the same words is named as the one it replaces', async () => {
  const ui = mount(backend({ rules: [{ term: 'ledger sync', team: 'Payments', at: '2026-12-01T00:00:00Z', id: 'old' }] }).call);
  await ui.settle();
  await measureLedgerSync(ui);
  assert.match(ui.read(), /It replaces the active rule “ledger sync” → Payments: those titles will no longer be recommended to Payments\./);
});

test('a blocked measure shows its blockers and no promise of an effect', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  await correct(ui, 'ABC-4', 'Platform', 'Dashboards are Platform');
  await measureLedgerSync(ui);
  assert.match(ui.read(), /Approval is blocked\./);
  assert.doesNotMatch(ui.read(), /If you approve/);
});

test('after approval the effect is shown at once, the rule is listed as active, and a new title can be tried', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  assert.match(ui.read(), /Active rules in ABC No rule is active yet/);
  await measureLedgerSync(ui);
  ui.type('loop-decision-reason', 'ABC-3 is a sync timeout, Ledger owns it');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(ui.read(), /Approved: Route tickets whose title mentions “ledger sync” to Ledger\. Recorded for ABC\. Active now: new tickets whose title mentions “ledger sync” are recommended to Ledger\. Nothing was written to Jira\./);
  assert.match(ui.html(), /data-act="route-try"/);
  assert.match(ui.read(), /Active rules in ABC 1 Used for recommendations after shared tests\..*“ledger sync” → Ledger · approved 12 Dec 2026 Pause/);
  assert.match(ui.read(), /Rule decisions in ABC Approved/, 'the history stays');

  ui.click('route-try');
  assert.equal(ui.focused.at(-1), '#route-title');
  ui.type('route-title', '  Ledger sync stuck after deploy  ');
  ui.submit('route-try');
  await ui.settle();
  assert.deepEqual(ui.calls.at(-1), { op: 'suggest', title: 'Ledger sync stuck after deploy' });
  assert.match(ui.html(), /id="route-result"[^>]*role="status"/);
  assert.match(ui.read(), /Ledger · from an approved rule This title mentions “ledger sync”, and the active rule sends those titles to Ledger\./);
  assert.equal(ui.focused.at(-1), '#route-title', 'the person can try another title straight away');

  ui.type('route-title', 'Card payment declined');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /No recommendation No shared test and no active rule covers this title\. A person chooses the component\./);
});

test('the title try refuses an empty or too long title without asking the server, and shows server refusals', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  ui.submit('route-try');
  ui.type('route-title', 'x'.repeat(256));
  ui.submit('route-try');
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'suggest').length, 0);
  assert.match(ui.read(), /Shorten the title to 255 characters or fewer \(it has 256\)\./);
  assert.match(ui.html(), /id="route-title"[^>]*maxlength="255"/);

  const refused = mount(async (p) => (p.op === 'suggest' ? { ok: false, error: 'You no longer have access to this project.' } : backend().call(p)));
  await refused.settle();
  refused.type('route-title', 'Ledger sync');
  refused.submit('route-try');
  await refused.settle();
  assert.match(refused.read(), /No recommendation could be made: You no longer have access to this project\./);
});

test('conflicting rules and a removed component are shown as needing a person, never as a team', async () => {
  const rules = [
    { term: 'refund', team: 'Payments', at: '2026-12-01T00:00:00Z', id: 'a' },
    { term: 'email', team: 'Platform', at: '2026-12-02T00:00:00Z', id: 'b' },
    { term: 'ledger', team: 'Ledger', at: '2026-12-03T00:00:00Z', id: 'c' },
  ];
  const ui = mount(backend({ rules, components: ['Payments', 'Platform'] }).call);
  await ui.settle();
  ui.type('route-title', 'Refund email bounced');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /A person must decide · rules disagree .*“email” → Platform, “refund” → Payments\. No team is recommended/);
  ui.type('route-title', 'Ledger export');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /A person must decide · component missing/);
});

test('a rule whose component left the project is listed for pausing, marked as not used', async () => {
  const ui = mount(backend({ rules: [{ term: 'ledger', team: 'Billing', at: '2026-12-03T00:00:00Z', id: 'c' }] }).call);
  await ui.settle();
  assert.match(ui.read(), /“ledger” → Billing .*Billing is no longer a component of ABC, so this rule recommends nothing\./);
  assert.match(ui.html(), /data-act="route-pause" data-id="c"/);
});

test('pausing asks first, then stops the rule and offers the way back through a new measure', async () => {
  const api = backend({ rules: [{ term: 'ledger sync', team: 'Ledger', at: '2026-12-03T00:00:00Z', id: '77777777777777777777777777777777' }] });
  const ui = mount(api.call);
  await ui.settle();
  ui.click('route-pause', { id: '77777777777777777777777777777777' });
  assert.equal(ui.calls.filter((c) => c.op === 'pauseRule').length, 0, 'nothing is paused before confirming');
  assert.match(ui.read(), /Pause “ledger sync” → Ledger\? New titles that mention “ledger sync” will no longer be recommended to Ledger\. Jira issues, rule decisions and shared tests stay as they are\./);
  assert.equal(ui.focused.at(-1), '[data-act="route-pause-confirm"]');

  ui.click('route-pause-cancel');
  assert.doesNotMatch(ui.read(), /Pause “ledger sync” → Ledger\?/);
  assert.equal(ui.focused.at(-1), '[data-act="route-pause"][data-id="77777777777777777777777777777777"]');

  ui.type('route-title', 'Ledger sync stuck');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /Ledger · from an approved rule/);
  ui.click('route-pause', { id: '77777777777777777777777777777777' });
  ui.click('route-pause-confirm');
  await ui.settle();
  assert.doesNotMatch(ui.read(), /from an approved rule/, 'a paused rule no longer appears to recommend');
  assert.match(ui.read(), /Active rules changed\. Suggest again to see the current answer\./);
  assert.deepEqual(ui.calls.filter((c) => c.op === 'pauseRule'), [{ op: 'pauseRule', id: '77777777777777777777777777777777' }]);
  assert.match(ui.read(), /Paused “ledger sync” → Ledger\. It recommends nothing now\. To bring it back, measure it again and approve it\./);
  assert.match(ui.read(), /No rule is active\. Anyone in the project can measure a rule/, 'after a pause, no “yet”');
  assert.doesNotMatch(ui.read(), /No rule is active yet/);
  assert.deepEqual((await api.call({ op: 'routing' })).activeRules, []);

  ui.click('route-remeasure');
  assert.match(ui.html(), /name="loop-term" value="ledger sync"/);
  assert.match(ui.html(), /value="Ledger" checked>/);
  assert.equal(ui.focused.at(-1), '#lp-measure');
});

test('a refused pause keeps the rule listed and says why', async () => {
  const ui = mount(async (p) => (p.op === 'pauseRule' ? { ok: false, error: 'This rule is no longer active. Refresh to see the current rules.' }
    : backend({ rules: [{ term: 'refund', team: 'Payments', at: '2026-12-03T00:00:00Z', id: 'x' }] }).call(p)));
  await ui.settle();
  ui.click('route-pause', { id: 'x' });
  ui.click('route-pause-confirm');
  await ui.settle();
  assert.match(ui.read(), /The rule was not paused: This rule is no longer active\. Refresh to see the current rules\./);
  assert.match(ui.read(), /“refund” → Payments/);
});

test('after a save, the check says its verdicts come from the shared test, not from a rule', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  assert.match(ui.read(), /Both verdicts come from the shared test just saved: shared tests come before approved rules\./);
});

test('an older server without activeRules or suggest keeps the page usable and says so', async () => {
  const api = backend();
  const ui = mount(async (p) => {
    if (p.op === 'suggest') return { ok: false, error: 'Unknown operation.' };
    const { activeRules: _ignored, ...legacy } = await api.call(p);
    return legacy;
  });
  await ui.settle();
  assert.match(ui.read(), /No rule is active yet/);
  assert.match(ui.read(), /To review 5/);
  ui.type('route-title', 'Ledger sync');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /No recommendation could be made: Unknown operation\./);
});

test('malformed activeRules are not shown as rules', async () => {
  const api = backend();
  const ui = mount(async (p) => { const r = await api.call(p); return p.op === 'routing' ? { ...r, activeRules: [{ term: 'x' }] } : r; });
  await ui.settle();
  assert.match(ui.read(), /Active rules could not be read: The app sent a reply this page does not understand\./);
  assert.doesNotMatch(ui.html(), /data-act="route-pause"/);
});

test('the measurement warns which titles would lose a recommendation to conflicting terms', async () => {
  const api = backend();
  const ui = mount(async (p) => {
    const reply = await api.call(p);
    if (p.op === 'simulate') Object.assign(reply.report as object, { conflictingKeys: ['ABC-3'] });
    return reply;
  });
  await ui.settle();
  await measureLedgerSync(ui);
  assert.match(ui.read(), /Rules would disagree on ABC-3.*person must choose/i);
});

test('a legacy approval saved without active rules is never advertised as a live recommendation', async () => {
  const api = backend();
  const ui = mount(async (p) => {
    const { activeRules: _ignored, ...legacy } = await api.call(p);
    return legacy;
  });
  await ui.settle();
  await measureLedgerSync(ui);
  ui.type('loop-decision-reason', 'Reviewed the exception');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(ui.read(), /Approval recorded.*activation could not be confirmed/i);
  assert.doesNotMatch(ui.read(), /Active now/);
});

// ── JURY-V2: verdict first, unambiguous success, guided ShopFlow walkthrough, governance ─────────────────────────
test('after a measure the verdict comes first in the report and takes the focus, before the table', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  await correct(ui, 'ABC-4', 'Platform', 'Dashboards are Platform');
  await measureLedgerSync(ui);
  const html = ui.html();
  assert.ok(html.indexOf('id="lp-verdict"') > 0 && html.indexOf('id="lp-verdict"') < html.indexOf('<table'), 'verdict before the table');
  assert.match(html, /id="lp-verdict"[^>]*class="loop-blockers"|class="loop-blockers"[^>]*id="lp-verdict"/);
  assert.equal(ui.focused.at(-1), '#lp-verdict');
  assert.match(ui.read(), /Approval is blocked\. The rule contradicts 1 shared test\. It would send ABC-4 “Ledger sync dashboard” to Ledger, but your shared test keeps it with Platform\./);

  const ready = mount(backend().call);
  await ready.settle();
  await measureLedgerSync(ready);
  assert.match(ready.read(), /Ready for a decision\. It fixes 2 and contradicts no shared test\. It changes 1 decision recorded in Jira, so approving needs a reason\./);
  assert.ok(ready.html().indexOf('id="lp-verdict"') < ready.html().indexOf('<table'));
});

test('a save says it worked first, and a blocked line names the old destination as now refused', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  const read = ui.read();
  assert.match(read, /Saved\. ABC-1 now belongs to Ledger in your shared tests\./);
  assert.ok(read.indexOf('Saved.') < read.indexOf('Blocked'), 'success comes before any verdict');
  assert.match(read, /Blocked · Payments for ABC-1 · Jira’s earlier choice, now refused by this test/);
  assert.match(read, /Pass · Ledger for ABC-1/);
  assert.match(ui.html(), /class="loop-check is-saved"/);
});

import { shopProject, shopSite } from '../scripts/shop.mjs';
const { readFile } = await import('node:fs/promises');
const SHOP_CSV = await readFile(new URL('../fixtures/shop-demo.csv', import.meta.url), 'utf8');
const guideStep = (ui: ReturnType<typeof mount>) => /<li class="loop-guide-step is-current" aria-current="step">([\s\S]*?)<\/li>/.exec(ui.html())?.[1] ?? '';

test('the ShopFlow walkthrough shows its steps, the current one, and a button that leads to the next control', async () => {
  const ui = mount(shopProject(SHOP_CSV), { sample: true });
  await ui.settle();
  assert.match(ui.html(), /<nav class="loop-guide" aria-label="ShopFlow walkthrough">/);
  assert.match(text(guideStep(ui)), /1 Confirm SHOP-1/);
  ui.click('guide-next');
  assert.match(ui.html(), /aria-label="Shared test for SHOP-1"/, 'the next step opens the row form');
  assert.equal(ui.focused.at(-1), '#lp-save', 'Jira is right: the reason is prefilled, so the focus is on Save');

  ui.click('loop-reason', { reason: 'Receipt emails belong to Notifications.' });
  ui.submit('loop-save');
  await ui.settle();
  assert.match(text(guideStep(ui)), /2 Correct SHOP-2 and SHOP-3 to Payments/);
  assert.match(ui.read(), /Saved\. SHOP-1 now belongs to Notifications/);
  assert.match(ui.html(), /id="lp-check"[\s\S]*data-act="guide-next"[^>]*>Next: correct SHOP-2/, 'the success box leads on');
  ui.click('guide-next');
  assert.match(ui.html(), /aria-label="Shared test for SHOP-2"/);
  assert.match(ui.html(), /id="lp-team-2" value="Payments" checked/, 'the guide preselects the walkthrough’s component');
  assert.equal(ui.focused.at(-1), '#lp-team-2', 'the focus is on the chosen component');
  ui.click('loop-cancel');

  for (const key of ['SHOP-2', 'SHOP-3']) await correct(ui, key, 'Payments', 'Payments owns captures.');
  assert.match(text(guideStep(ui)), /3 Measure “retry” → Payments/);
  ui.click('guide-next');
  assert.match(ui.html(), /name="loop-term" value="retry"/);
  assert.equal(ui.focused.at(-1), '#lp-measure');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Approval is blocked/);
  assert.match(text(guideStep(ui)), /4 Measure “transaction” and approve it/);

  ui.click('guide-next');
  assert.match(ui.html(), /name="loop-term" value="transaction"/);
  ui.submit('loop-rule');
  await ui.settle();
  const before = ui.calls.length;
  ui.click('guide-next');
  assert.equal(ui.focused.at(-1), '#lp-approve', 'the reason is optional here, so the next control is the approval itself');
  await ui.settle();
  assert.equal(ui.calls.length, before, 'Show me / Next never decides');
  assert.match(ui.read(), /Reason \(optional\)/);
  ui.type('loop-decision-reason', 'Transactions are Payments.');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(text(guideStep(ui)), /5 Try a new title/);
  assert.match(ui.html(), /class="loop-guide-step is-done"><span class="loop-guide-n">1<\/span> <span class="loop-guide-label">Confirm SHOP-1/);

  ui.type('route-title', 'Transaction failed');
  ui.submit('route-try');
  await ui.settle();
  assert.equal(guideStep(ui), '');
  assert.match(ui.read(), /Walkthrough done/);
});

test('a real project shows no walkthrough', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  assert.doesNotMatch(ui.html(), /loop-guide/);
});

test('a contributor can save a new test and measure, but cannot decide, pause or replace a test', async () => {
  const api = backend({ admin: false, rules: [{ term: 'refund', team: 'Payments', at: '2026-12-03T00:00:00Z', id: 'r1' }] });
  const ui = mount(api.call);
  await ui.settle();
  assert.match(ui.read(), /You can save a shared test on a ticket that has none and measure rules\. A project administrator approves, pauses or replaces them\./);
  assert.doesNotMatch(ui.html(), /data-act="route-pause"/);
  assert.match(ui.read(), /Only a project administrator can pause a rule\./);

  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  assert.match(ui.read(), /Saved\. ABC-1 now belongs to Ledger/);
  assert.doesNotMatch(ui.html(), /data-act="loop-correct" data-key="ABC-1"/, 'no replacement offered');
  assert.doesNotMatch(ui.html(), /data-act="loop-keep" data-key="ABC-1"/);
  assert.match(ui.html(), /data-act="loop-correct" data-key="ABC-2"/, 'tickets without a test can still be saved');

  await correct(ui, 'ABC-2', 'Ledger', 'Ledger owns the sync job');
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Deterministic simulation/);
  assert.doesNotMatch(ui.html(), /id="lp-approve"|id="lp-reject"/);
  assert.match(ui.read(), /Only a project administrator can approve or reject this rule\. Share this measure with one\./);
});

test('rule decisions and tests name who made them, and recent activity is listed quietly', async () => {
  const api = backend();
  const ui = mount(api.call);
  await ui.settle();
  await measureLedgerSync(ui);
  ui.type('loop-decision-reason', 'ABC-3 is a sync timeout, Ledger owns it');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(ui.read(), /Rule decisions in ABC Approved · 12 Dec 2026 · by Member [0-9a-f]{6}/);
  ui.click('loop-filter', { filter: 'corrected' });
  assert.match(ui.read(), /Corrected to Ledger · Ledger owns the sync job · Member [0-9a-f]{6}/);
  assert.match(ui.html(), /<details class="loop-activity"><summary>Recent activity <span class="route-count">3<\/span><\/summary>/);
  assert.match(ui.read(), /Approved "ledger sync" → Ledger · Member [0-9a-f]{6} · 12 Dec 2026/);
  assert.match(ui.read(), /Saved Test → Ledger · Member [0-9a-f]{6}/);
});

test('a malformed activity list or permission flag is never shown as data', async () => {
  const api = backend();
  const ui = mount(async (p) => { const r = await api.call(p); return p.op === 'routing' ? { ...r, audit: [{ action: 'delete', actor: 'x', at: 'y', detail: 'z' }] } : r; });
  await ui.settle();
  assert.match(ui.read(), /To review 5/);
  assert.doesNotMatch(ui.html(), /loop-activity/);
  const bad = mount(async (p) => { const r = await api.call(p); return p.op === 'routing' ? { ...r, canManage: 'yes' } : r; });
  await bad.settle();
  assert.match(bad.read(), /Decisions could not be read/);
});

// ── JURY-V3: a safer alternative offered with a risky measure, measured on request, never approved for the person ──

async function shopWithTests(csv = SHOP_CSV) {
  // The approval, pause and replacement must have distinct times even on a fast test runner.
  let clock = Date.UTC(2026, 11, 13, 12);
  const site = shopSite(csv, { now: () => new Date(clock += 1000) });
  const call = site.session('shopflow-demo-admin', { admin: true }) as (p: Payload) => Promise<Record<string, unknown>>;
  for (const [key, team] of [['SHOP-1', 'Notifications'], ['SHOP-2', 'Payments'], ['SHOP-3', 'Payments']] as const) {
    const { decisions } = await call({ op: 'routing' }) as { decisions: { key: string; revision: string }[] };
    await call({ op: 'save', key, team, reason: 'Team decision.', revision: decisions.find((x) => x.key === key)!.revision });
  }
  return call;
}

test('a blocked retry measure keeps its verdict first and offers transaction, measured without approving', async () => {
  const ui = mount(await shopWithTests(), { sample: true });
  await ui.settle();
  ui.click('loop-term', { term: 'retry' });
  ui.submit('loop-rule');
  await ui.settle();
  const html = ui.html();
  assert.ok(html.indexOf('id="lp-verdict"') < html.indexOf('id="lp-alternative"'), 'the blocked verdict comes before the alternative');
  assert.match(ui.read(), /Approval is blocked\./);
  assert.match(ui.read(), /Corrections behind this rule: SHOP-2, SHOP-3\. Other tickets matching “retry”: SHOP-1\./, 'V8-4: each list names its own rule');
  assert.match(ui.read(), /Safer option: “transaction” → Payments keeps the corrections behind this rule \(SHOP-2, SHOP-3\) and contradicts no shared test\./);
  assert.match(ui.read(), /Other tickets matching “transaction”: SHOP-4 already agrees\. It fixes no ticket beyond those corrections\./);
  assert.match(ui.read(), /Not evidence that it holds on new tickets/);
  assert.match(html, /data-act="loop-alternative"[^>]*>Measure “transaction”<\/button>/);
  ui.click('loop-alternative');
  await ui.settle();
  const measures = ui.calls.filter((c) => c.op === 'simulate');
  assert.deepEqual(measures.at(-1), { op: 'simulate', rule: { term: 'transaction', team: 'Payments' } });
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0, 'measuring never approves');
  assert.match(ui.read(), /Ready for a decision\. It fixes 2 and contradicts no shared test\./);
  assert.doesNotMatch(ui.html(), /id="lp-alternative"/);
  assert.ok(ui.focused.includes('#lp-verdict'));
});

test('a malformed alternative is dropped and the blocked verdict stays', async () => {
  const real = await shopWithTests();
  const ui = mount(async (p) => {
    const out = await real(p);
    if (p.op === 'simulate') (out.report as Record<string, unknown>).alternative = { rule: { term: 'transaction', team: 'Checkout' } };
    return out;
  }, { sample: true });
  await ui.settle();
  ui.click('loop-term', { term: 'retry' });
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(ui.read(), /Approval is blocked\./);
  assert.doesNotMatch(ui.html(), /lp-alternative|loop-alternative/);
});

// ── V8-2: a word chip measures the destination of its own pattern, with five tests and several patterns ───────────

/** The five shared tests of the V8 Jira site, saved through the real ShopFlow resolver. */
async function shopWithFiveTests() {
  const call = await shopWithTests();
  for (const [key, team] of [['SHOP-5', 'Checkout'], ['SHOP-6', 'Notifications']] as const) {
    const { decisions } = await call({ op: 'routing' }) as { decisions: { key: string; revision: string }[] };
    await call({ op: 'save', key, team, reason: 'Team decision.', revision: decisions.find((x) => x.key === key)!.revision });
  }
  return call;
}
/** A second pattern served first, sharing “retry” but leading to Notifications. */
const EMAILS = { from: 'Checkout', to: 'Notifications', tickets: ['SHOP-1', 'SHOP-6'], terms: ['retry', 'email'] };
const withEmails = (real: (p: Payload) => Promise<Record<string, unknown>>) => async (p: Payload) => {
  const out = await real(p);
  if (p.op === 'routing' && Array.isArray(out.patterns)) out.patterns = [EMAILS, ...out.patterns];
  return out;
};
const lastMeasure = (ui: ReturnType<typeof mount>) => ui.calls.filter((c) => c.op === 'simulate').at(-1);

for (const sample of [true, false]) {
  test(`a word chip measures its pattern’s component even after another was selected (sample ${sample})`, async () => {
    const ui = mount(await shopWithFiveTests(), { sample });
    await ui.settle();
    assert.match(ui.html(), /data-act="loop-term" data-term="retry"/);
    ui.type('loop-rule-team', 'Notifications');
    ui.click('loop-term', { term: 'retry' });
    assert.match(ui.html(), /value="Payments" checked/, 'the chip selects the component its corrections moved to');
    ui.submit('loop-rule');
    await ui.settle();
    assert.deepEqual(lastMeasure(ui), { op: 'simulate', rule: { term: 'retry', team: 'Payments' } });
  });
}

test('with several patterns, each chip follows the selected pattern, never a fixed component', async () => {
  const ui = mount(withEmails(await shopWithFiveTests()), { sample: false });
  await ui.settle();
  assert.match(ui.read(), /1 other pattern: Checkout → Payments/);
  ui.click('loop-term', { term: 'retry' });
  ui.submit('loop-rule');
  await ui.settle();
  assert.deepEqual(lastMeasure(ui), { op: 'simulate', rule: { term: 'retry', team: 'Notifications' } }, 'the first pattern leads to Notifications');

  ui.click('loop-pattern', { index: '1' });
  ui.type('loop-rule-team', 'Checkout');
  ui.click('loop-term', { term: 'retry' });
  ui.submit('loop-rule');
  await ui.settle();
  assert.deepEqual(lastMeasure(ui), { op: 'simulate', rule: { term: 'retry', team: 'Payments' } }, 'the chip of Checkout → Payments measures Payments');
});

test('a component chosen after the chip is kept, and the chip is only a word suggestion', async () => {
  const ui = mount(await shopWithFiveTests(), { sample: false });
  await ui.settle();
  ui.click('loop-term', { term: 'retry' });
  ui.type('loop-rule-team', 'Checkout');
  ui.submit('loop-rule');
  await ui.settle();
  assert.deepEqual(lastMeasure(ui), { op: 'simulate', rule: { term: 'retry', team: 'Checkout' } });
});

// ── ShopFlow guide: it claims only what the person can see now ─────────────────────────────────────────────────────

/** SHOP-1 to SHOP-3 saved, “retry” measured, then “transaction” → Payments measured and approved through the page. */
async function shopApproved() {
  const ui = mount(await shopWithTests(), { sample: true });
  await ui.settle();
  for (const term of ['retry', 'transaction']) {
    ui.click('loop-term', { term });
    ui.submit('loop-rule');
    await ui.settle();
  }
  ui.type('loop-decision-reason', 'Transactions are Payments.');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(text(guideStep(ui)), /5 Try a new title/);
  return ui;
}

test('the guide preselects Payments for SHOP-2 and SHOP-3, saves nothing by itself, and a manual Correct preselects nothing', async () => {
  const call = shopProject(SHOP_CSV) as (p: Payload) => Promise<Record<string, unknown>>;
  const { decisions } = await call({ op: 'routing' }) as { decisions: { key: string; revision: string }[] };
  await call({ op: 'save', key: 'SHOP-1', team: 'Notifications', reason: 'Team decision.', revision: decisions.find((x) => x.key === 'SHOP-1')!.revision });
  const ui = mount(call, { sample: true });
  await ui.settle();
  assert.match(text(guideStep(ui)), /2 Correct SHOP-2 and SHOP-3 to Payments/);

  ui.click('loop-correct', { key: 'SHOP-2' });
  assert.doesNotMatch(ui.html(), / checked/, 'a manual Correct leaves the choice to the person');
  ui.click('loop-cancel');

  ui.click('guide-next');
  assert.match(ui.html(), /aria-label="Shared test for SHOP-2"[\s\S]*id="lp-team-2" value="Payments" checked/);
  assert.match(ui.html(), /<textarea id="lp-reason" name="loop-reason" rows="2" maxlength="\d+">Payments owns this work, not Checkout\.<\/textarea>/, 'the reason is a suggestion the person can edit');
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'save').length, 0, 'preselecting never saves');

  ui.type('loop-reason', 'Payments owns captures.');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.html(), /id="lp-check"[\s\S]*data-act="guide-next"[^>]*>Next: correct SHOP-3/);
  ui.click('guide-next');
  assert.match(ui.html(), /aria-label="Shared test for SHOP-3"[\s\S]*id="lp-team-2" value="Payments" checked/, 'Next preselects too');
  ui.click('loop-cancel');
  ui.click('loop-correct', { key: 'SHOP-3' });
  assert.doesNotMatch(ui.html(), / checked/);
});

test('after approval, a title no rule matches does not finish the walkthrough as if Payments had been seen', async () => {
  const ui = await shopApproved();
  ui.type('route-title', 'Promo code lost');
  ui.submit('route-try');
  await ui.settle();
  assert.match(text(guideStep(ui)), /5 Try a new title/, 'still the current step');
  assert.doesNotMatch(ui.read(), /Walkthrough done/);

  ui.type('route-title', 'Transaction failed');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /Payments · from an approved rule/);
  assert.match(ui.read(), /Walkthrough done/);
});

test('after pausing “transaction”, the old approval no longer shows the approve step as done', async () => {
  const ui = await shopApproved();
  ui.type('route-title', 'Transaction failed');
  ui.submit('route-try');
  await ui.settle();
  assert.match(ui.read(), /Walkthrough done/);

  const id = /data-act="route-pause" data-id="([^"]+)"/.exec(ui.html())?.[1] ?? '';
  ui.click('route-pause', { id });
  ui.click('route-pause-confirm');
  await ui.settle();
  assert.match(ui.read(), /Paused “transaction” → Payments/);
  assert.match(ui.read(), /Recent activity .*Paused "transaction" → Payments/);
  assert.match(ui.read(), /Past approvals stay in the history/);
  assert.doesNotMatch(ui.read(), /Walkthrough done/);
  assert.match(text(guideStep(ui)), /4 Measure “transaction” and approve it/);
  assert.doesNotMatch(ui.html(), /class="loop-guide-step is-done"><span class="loop-guide-n">4</);

  ui.click('loop-refresh');
  await ui.settle();
  assert.match(text(guideStep(ui)), /4 Measure “transaction” and approve it/, 'a reload reads the same: the rule is paused');

  ui.click('loop-term', { term: 'transaction' });
  ui.submit('loop-rule');
  await ui.settle();
  ui.type('loop-decision-reason', 'Rechecked the transaction rule.');
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.match(text(guideStep(ui)), /5 Try a new title/, 'a new approval needs a fresh example');
});

test('refresh cannot silently rebase a draft over another reviewer’s saved test', async () => {
  const api = backend();
  const ui = mount(api.call);
  const other = mount(api.call);
  await Promise.all([ui.settle(), other.settle()]);
  ui.click('loop-filter', { filter: 'all' });
  ui.click('loop-correct', { key: 'ABC-1' });
  ui.type('loop-team', 'Ledger');
  ui.type('loop-reason', 'My older draft');
  await correct(other, 'ABC-1', 'Platform', 'New team decision');
  ui.click('loop-refresh');
  await ui.settle();
  assert.match(ui.read(), /New team decision/);
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /changed/i);
  assert.match(ui.read(), /New team decision/);
  assert.doesNotMatch(ui.read(), /Saved\. ABC-1/);
});

test('a change in scan coverage invalidates a report even when the visible rows did not change', async () => {
  const api = backend();
  let truncated = false;
  const ui = mount(async (payload) => {
    const reply = await api.call(payload);
    return payload.op === 'routing' ? { ...reply, truncated } : reply;
  });
  await ui.settle();
  await measureLedgerSync(ui);
  assert.match(ui.read(), /Ready for a decision/);
  truncated = true;
  ui.click('loop-refresh');
  await ui.settle();
  assert.match(ui.read(), /Measure the rule again/);
});

test('Next measures both sample rules with one click and never decides for the reviewer', async () => {
  const ui = mount(await shopWithTests(), { sample: true });
  await ui.settle();
  for (const [term, verdict] of [['retry', 'Approval is blocked'], ['transaction', 'Ready for a decision']] as const) {
    ui.click('guide-next', { run: 'measure' });
    await ui.settle();
    assert.equal(ui.calls.at(-1)?.op, 'simulate');
    assert.deepEqual(ui.calls.at(-1)?.rule, { term, team: 'Payments' });
    assert.ok(ui.read().includes(verdict));
    assert.equal(ui.focused.at(-1), '#lp-verdict');
    assert.ok(!ui.calls.some((c) => c.op === 'decide'));
  }
});

// ── JURY-1afccfa: the guide suggests what it can, the person still saves; wording follows the rule measured ───────

test('the guide suggests an editable reason for SHOP-2 and SHOP-3 that the person still saves; a manual Correct suggests none', async () => {
  const call = shopProject(SHOP_CSV) as (p: Payload) => Promise<Record<string, unknown>>;
  const { decisions } = await call({ op: 'routing' }) as { decisions: { key: string; revision: string }[] };
  await call({ op: 'save', key: 'SHOP-1', team: 'Notifications', reason: 'Team decision.', revision: decisions.find((x) => x.key === 'SHOP-1')!.revision });
  const ui = mount(call, { sample: true });
  await ui.settle();
  ui.click('guide-next');
  assert.match(ui.html(), /<textarea id="lp-reason"[^>]*>Payments owns this work, not Checkout\.<\/textarea>/, 'a reason is suggested');
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'save').length, 0, 'suggesting never saves');
  ui.type('loop-reason', '  ');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /Write the reason\. Your team will read it\./, 'the validation stays explicit');
  ui.type('loop-reason', 'Payments owns captures, not Checkout.');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /Saved\. SHOP-2 now belongs to Payments/);
  assert.deepEqual(ui.calls.filter((c) => c.op === 'save').map((c) => c.reason), ['Payments owns captures, not Checkout.']);

  ui.click('guide-next');
  assert.match(ui.html(), /aria-label="Shared test for SHOP-3"[\s\S]*<textarea id="lp-reason"[^>]*>Payments owns captures, not Checkout\.<\/textarea>/, 'the team’s last reason comes first');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /Saved\. SHOP-3 now belongs to Payments/, 'one click on Save accepts the suggestion');

  ui.click('loop-filter', { filter: 'all' });
  ui.click('loop-correct', { key: 'SHOP-4' });
  assert.match(ui.html(), /<textarea id="lp-reason"[^>]*><\/textarea>/, 'a manual Correct leaves the reason empty');
});

test('step 5 offers an example title only when the field is empty, never over what the person typed', async () => {
  const ui = await shopApproved();
  ui.click('guide-next');
  assert.equal(ui.focused.at(-1), '#route-title');
  ui.submit('route-try');
  await ui.settle();
  assert.deepEqual(ui.calls.filter((c) => c.op === 'suggest').at(-1), { op: 'suggest', title: 'Transaction export fails' });
  assert.match(ui.read(), /Walkthrough done/);

  const typed = await shopApproved();
  typed.type('route-title', 'Promo code lost');
  typed.click('guide-next');
  typed.submit('route-try');
  await typed.settle();
  assert.deepEqual(typed.calls.filter((c) => c.op === 'suggest').at(-1), { op: 'suggest', title: 'Promo code lost' });
});

test('a member sees the proposed rule without corrections attributed to them', async () => {
  const api = backend({ admin: false });
  const ui = mount(api.call);
  await ui.settle();
  await correct(ui, 'ABC-1', 'Ledger', 'Ledger owns the sync job');
  await correct(ui, 'ABC-2', 'Ledger', 'Ledger owns the sync job');
  const html = ui.html();
  const card = text(html.slice(html.indexOf('<h2 id="lp-h-rule"'), html.indexOf('<form data-form="loop-rule"')));
  assert.match(card, /Shared tests for ABC-1, ABC-2 specify Ledger instead of Payments\. Their titles share “ledger sync”/);
  assert.match(card, /Written from these corrections with a fixed template\. No model wrote it\./);
  assert.doesNotMatch(card, /\byou moved\b|\byour corrections\b/i);
});

test('after measuring “transaction”, the proposed rule no longer says the titles share “retry”', async () => {
  const ui = mount(await shopWithTests(), { sample: true });
  await ui.settle();
  ui.click('guide-next', { run: 'measure' });
  await ui.settle();
  ui.click('loop-alternative');
  await ui.settle();
  assert.match(ui.read(), /Ready for a decision/);
  assert.doesNotMatch(ui.read(), /share “retry”/);
  assert.match(ui.read(), /Their titles share “transaction”/);
});

test('a pause that worked stays reported as done when the refresh after it fails', async () => {
  const api = backend({ rules: [{ term: 'refund', team: 'Payments', at: '2026-12-03T00:00:00Z', id: '88888888888888888888888888888888' }] });
  let paused = false;
  const ui = mount(async (p) => {
    if (p.op === 'routing' && paused) return { ok: false, error: 'Jira did not answer.' };
    const r = await api.call(p);
    if (p.op === 'pauseRule') paused = true;
    return r;
  });
  await ui.settle();
  ui.click('route-pause', { id: '88888888888888888888888888888888' });
  ui.click('route-pause-confirm');
  await ui.settle();
  assert.match(ui.read(), /Paused “refund” → Payments\. It recommends nothing now\./);
  assert.match(ui.read(), /The pause is saved\. Only the refresh failed: select Refresh to update the decisions\./);
  assert.match(ui.read(), /Decisions could not be refreshed: Jira did not answer\./);
  assert.doesNotMatch(ui.read(), /The rule was not paused/);
  assert.equal(ui.focused.at(-1), '#route-paused');
});

// ── VALIDATION-JIRA-V4: N1, N2, N5, N7, N8, N10, N13 ────────────────────────────────────────────────────────────────

/** Measures with the guide, approves “transaction”, then pauses it: the state N1 was found in. */
async function shopPaused(ui: ReturnType<typeof mount>) {
  for (const term of ['retry', 'transaction']) {
    ui.click('loop-term', { term });
    ui.submit('loop-rule');
    await ui.settle();
  }
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  const id = /data-act="route-pause" data-id="([^"]+)"/.exec(ui.html())?.[1] ?? '';
  ui.click('route-pause', { id });
  ui.click('route-pause-confirm');
  await ui.settle();
}

test('N1: coming back to the sample keeps the walkthrough step and the proposed rule; a new sample starts at “retry”', async () => {
  const call = await shopWithTests();
  const ui = mount(call, { sample: true });
  await ui.settle();
  await shopPaused(ui);
  assert.match(text(guideStep(ui)), /4 Measure “transaction” and approve it/);

  const back = mount(call, { sample: true, again: ui });
  await back.settle();
  assert.match(text(guideStep(back)), /4 Measure “transaction” and approve it/, 'the measure of “retry” is remembered for this sample');
  assert.match(back.html(), /class="loop-guide-step is-done"><span class="loop-guide-n">3</);
  assert.match(back.html(), /name="loop-term" value="transaction"/, 'the draft is the one the person left');
  assert.match(back.read(), /Paused "transaction" → Payments/, 'tests and activity come from the same sample');
  assert.equal(back.calls.filter((c) => c.op === 'decide').length, 1, 'remounting writes nothing');

  const fresh = mount(await shopWithTests(), { sample: true });
  await fresh.settle();
  assert.match(text(guideStep(fresh)), /3 Measure “retry”/, 'a new sample keeps the initial retry scenario');
  assert.match(fresh.html(), /name="loop-term" value="retry"/);
});

test('N2: a reload does not propose a rule the team rejected, and a rejected draft says when it was rejected', async () => {
  const call = await shopWithTests();
  const ui = mount(call);
  await ui.settle();
  assert.match(ui.html(), /name="loop-term" value="retry"/, 'first proposal unchanged');
  assert.doesNotMatch(ui.read(), /was rejected/);
  ui.submit('loop-rule');
  await ui.settle();
  ui.type('loop-decision-reason', 'Too broad: SHOP-1 is a receipt retry.');
  ui.click('loop-decide', { choice: 'reject' });
  await ui.settle();
  assert.match(ui.read(), /“retry” → Payments was rejected on \d{1,2} \w{3} \d{4}/);

  const reload = mount(call);
  await reload.settle();
  assert.match(reload.html(), /name="loop-term" value="transaction"/, 'the next word of the pattern is proposed');
  assert.doesNotMatch(reload.read(), /was rejected/);
  reload.click('loop-term', { term: 'retry' });
  assert.match(reload.read(), /“retry” → Payments was rejected on \d{1,2} \w{3} \d{4} ?\. You can still measure it again\./, 'chosen by hand, it is allowed and named');
  assert.equal(reload.calls.filter((c) => c.op !== 'routing').length, 0, 'proposing writes nothing');
});

const historyItems = (ui: ReturnType<typeof mount>) => [...ui.html().matchAll(/<section class="loop-history"[\s\S]*?<\/section>/g)].map((m) => text(m[0]))[0] ?? '';

test('N5: each approval in the history says whether it is active, paused, replaced, or only not active', async () => {
  const call = await shopWithTests();
  const ui = mount(call);
  await ui.settle();
  await shopPaused(ui);
  ui.click('loop-term', { term: 'transaction' });
  ui.submit('loop-rule');
  await ui.settle();
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  ui.click('loop-term', { term: 'transaction' });
  ui.submit('loop-rule');
  await ui.settle();
  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  const STATUS = /Approved · [^·]+ · by Member [0-9a-f]{6} · (Active now|Paused [^·]+? UTC|Replaced by a later approval|Not active now) Route/g;
  const statuses = [...historyItems(ui).matchAll(STATUS)].map((m) => m[1]!);
  assert.equal(statuses.length, 3);
  assert.equal(statuses[0], 'Active now');
  assert.equal(statuses[1], 'Replaced by a later approval', 'approved again with no pause in between');
  assert.match(statuses[2]!, /^Paused \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC$/, 'a pause recorded after this approval');

  // Without the activity list, a pause cannot be proven: the line stays neutral.
  const blind = mount(async (p) => { const r = await call(p) as Record<string, unknown>; return p.op === 'routing' ? { ...r, audit: [] } : r; });
  await blind.settle();
  const id = /data-act="route-pause" data-id="([^"]+)"/.exec(blind.html())?.[1] ?? '';
  blind.click('route-pause', { id });
  blind.click('route-pause-confirm');
  await blind.settle();
  const after = [...historyItems(blind).matchAll(STATUS)].map((m) => m[1]);
  assert.deepEqual(after, ['Not active now', 'Replaced by a later approval', 'Replaced by a later approval'], 'a later approval is proof; a pause is not guessed');
  assert.doesNotMatch(historyItems(blind), /Rejected · [^·]+ · by Member [0-9a-f]{6} · (Active|Paused|Replaced|Not active)/, 'a rejection carries no status');
});

test('N7: before any approval the empty list says “yet”', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  assert.match(ui.read(), /No rule is active yet\. Anyone in the project can measure a rule/);
});

test('M2: with no active rule, members are told they can measure and only administrators approve', async () => {
  const hint = /Anyone in the project can measure a rule\. Only a project administrator can approve one to enable recommendations\./;
  for (const admin of [false, true]) {
    const ui = mount(backend({ admin }).call);
    await ui.settle();
    assert.match(ui.read(), hint, admin ? 'admin' : 'member');
    assert.doesNotMatch(ui.read(), /A project administrator can measure and approve/, 'measuring is not reserved to administrators');
  }
});

test('N8: activity shows the time, and stays open after an action once the person opened it', async () => {
  const ui = mount(await shopWithTests());
  await ui.settle();
  assert.match(ui.read(), /Saved Test → Payments · Member [0-9a-f]{6} · \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC/);
  assert.match(ui.html(), /<details class="loop-activity">/, 'folded by default');
  ui.toggle(true);
  await shopPaused(ui);
  assert.match(ui.html(), /<details class="loop-activity" open>/);
  ui.toggle(false);
  ui.click('loop-refresh');
  await ui.settle();
  assert.match(ui.html(), /<details class="loop-activity">/);
});

test('N10: in the sample, the “Saved” card leaves once the next step measures', async () => {
  const ui = mount(await shopWithTests(), { sample: true });
  await ui.settle();
  ui.click('loop-filter', { filter: 'all' });
  ui.click('loop-correct', { key: 'SHOP-4' });
  ui.type('loop-team', 'Payments');
  ui.type('loop-reason', 'Payments owns exports.');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /Saved\. SHOP-4 now belongs to Payments/);
  ui.click('guide-next', { run: 'measure' });
  await ui.settle();
  assert.match(ui.read(), /Approval is blocked/);
  assert.doesNotMatch(ui.read(), /Saved\. SHOP-4/);
});

test('N13: an empty reason marks the field invalid and points it at the message', async () => {
  const ui = mount(backend().call);
  await ui.settle();
  ui.click('loop-correct', { key: 'ABC-1' });
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.read(), /Choose a component first/);
  assert.doesNotMatch(ui.html(), /<textarea[^>]*aria-invalid/);
  ui.type('loop-team', 'Ledger');
  ui.submit('loop-save');
  await ui.settle();
  assert.match(ui.html(), /<textarea id="lp-reason" name="loop-reason"[^>]* aria-invalid="true" aria-describedby="lp-row-msg"/);
  ui.type('loop-reason', 'Ledger owns the sync job');
  ui.submit('loop-save');
  await ui.settle();
  assert.doesNotMatch(ui.html(), /aria-invalid/);
});

// ── Step 4 of the guide: it leads to the decision, never takes it ─────────────────────────────────────────────────

/** ShopFlow plus a Checkout ticket about a transaction: approving “transaction” → Payments changes a Jira decision. */
const SHOP_CSV_BREAKS = `${SHOP_CSV.trimEnd()}\nTransaction fee shown twice at checkout,Checkout,The basket shows the card fee on two lines.\n`;

async function shopMeasured(csv: string) {
  const ui = mount(await shopWithTests(csv), { sample: true });
  await ui.settle();
  ui.click('loop-term', { term: 'retry' });
  ui.submit('loop-rule');
  await ui.settle();
  ui.click('loop-term', { term: 'transaction' });
  ui.submit('loop-rule');
  await ui.settle();
  assert.match(text(guideStep(ui)), /4 Measure “transaction” and approve it/);
  return ui;
}

test('when the measure makes the reason required, step 4 leads to the reason field and nothing is decided', async () => {
  const ui = await shopMeasured(SHOP_CSV_BREAKS);
  assert.match(ui.read(), /Ready for a decision\..*approving needs a reason/);
  assert.match(ui.html(), /id="lp-check"[\s\S]*data-act="guide-next"[^>]*>Next: approve “transaction”/);
  for (const act of ['guide-next', 'guide-next']) {
    ui.click(act);
    assert.equal(ui.focused.at(-1), '#lp-decision-reason');
  }
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0, 'the guide never decides');

  ui.click('loop-decide', { choice: 'approve' });
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0, 'an empty reason stops a required approval in the page');
  assert.match(ui.read(), /Explain why changing 1 decision recorded in Jira is acceptable\./);
});

test('the server still refuses a required approval without a reason, whatever the page did', async () => {
  const call = await shopWithTests(SHOP_CSV_BREAKS);
  const sim = await call({ op: 'simulate', rule: { term: 'transaction', team: 'Payments' } }) as { revision: string };
  const reply = await call({ op: 'decide', rule: { term: 'transaction', team: 'Payments' }, choice: 'approve', reason: '', revision: sim.revision });
  assert.equal(reply.ok, false);
  assert.match(String(reply.error), /Explain why changing 1 decision recorded in Jira is acceptable/);
});

test('a held Enter key cannot carry from Show me onto Approve rule', async () => {
  const ui = await shopMeasured(SHOP_CSV);
  ui.click('guide-next');
  assert.equal(ui.focused.at(-1), '#lp-approve');
  assert.equal(ui.keydown('loop-decide', true), true, 'an auto-repeated key on a decision button is ignored');
  assert.equal(ui.keydown('loop-decide', false), false, 'a fresh key press still works');
  assert.equal(ui.keydown('guide-next', true), false, 'other buttons keep their behaviour');
  await ui.settle();
  assert.equal(ui.calls.filter((c) => c.op === 'decide').length, 0);
});
