import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountProject, type LoopMount } from './project-view.ts';

type Payload = Record<string, unknown>;
type Reply = unknown;
type Handler = (payload: Payload) => Reply | Promise<Reply>;
type Fake = { type: string; target?: unknown; preventDefault?: () => void };

const ticket = (extra: Record<string, unknown> = {}) => ({
  key: 'KAFKA-12', title: 'Consumer stalls after rebalance', at: null, from: null, to: null,
  teams: ['clients', 'streams'], revision: 'r1', ...extra,
});
const saved = (key = 'KAFKA-9', team = 'streams', reason = 'Owned by streams', at = '2026-12-10T09:30:00Z') => ({ key, team, reason, at });

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function setup(handler: Handler, projectKey = 'KAFKA', loop?: LoopMount, options?: { sample?: boolean; publicDemo?: boolean }) {
  const calls: Payload[] = [];
  const invoke = (payload: Payload) => { calls.push(payload); return Promise.resolve(handler(payload)); };
  const listeners: { type: string; fn: (event: Fake) => void }[] = [];
  const focused: string[] = [];
  // The page skeleton holds empty `data-region` slots; each region is drawn on its own, so the markup is their sum.
  const regions = new Map<string, { innerHTML: string; focus: () => void }>();
  let frame = '';
  const host = {
    get innerHTML() {
      return frame.replace(/<div data-region="([^"]+)"><\/div>/g, (_, name: string) => regions.get(name)?.innerHTML ?? '');
    },
    set innerHTML(html: string) { frame = html; regions.clear(); },
    addEventListener(type: string, fn: (event: Fake) => void, options?: { signal?: AbortSignal }) {
      const entry = { type, fn };
      listeners.push(entry);
      options?.signal?.addEventListener('abort', () => { listeners.splice(listeners.indexOf(entry), 1); });
    },
    querySelector(selector: string) {
      if (selector === ".project-cases") return frame.includes("project-cases") ? { addEventListener() {} } : null;
      const name = /^\[data-region="([^"]+)"\]$/.exec(selector)?.[1];
      if (!name) return { focus: () => { focused.push(selector); } };
      if (!regions.has(name)) regions.set(name, { innerHTML: '', focus: () => { focused.push(selector); } });
      return regions.get(name)!;
    },
  };
  const fire = (event: Fake) => { for (const l of [...listeners].filter((l) => l.type === event.type)) l.fn(event); };
  /** A control the way the browser reports it: `closest` finds itself for the selectors it matches. */
  const control = (selectors: string[], props: Record<string, unknown>) => {
    const el: Record<string, unknown> = { dataset: {}, ...props };
    el.closest = (selector: string) => (selectors.includes(selector) ? el : null);
    return el;
  };
  const click = (act: string, data: Record<string, string> = {}) =>
    fire({ type: 'click', target: control(['[data-act]'], { dataset: { act, ...data } }) });
  const type = (name: string, value: string) => fire({ type: 'input', target: control([], { name, value }) });
  const choose = (value: string) => fire({ type: 'change', target: control([], { name: 'team', value }) });
  const submit = (form: string) => {
    let prevented = false;
    fire({ type: 'submit', target: control(['form[data-form]'], { dataset: { form } }), preventDefault: () => { prevented = true; } });
    return () => prevented;
  };
  const mount = () => mountProject(host as unknown as HTMLElement, invoke, projectKey, loop, options);
  mount();
  return { host, calls, focused, click, type, choose, submit, mount, listeners };
}

/** Mount, let the first list land, and open one ticket. */
async function withTicket(handler: Handler = () => ({ ok: true, tests: [] })) {
  const base: Handler = (p) => (p.op === 'inspect' ? { ok: true, ticket: ticket() } : handler(p));
  const s = setup(base);
  await tick();
  s.type('ticket', 'kafka-12');
  s.submit('ticket');
  await tick();
  return s;
}

test('outside Forge there is no project: it says so, links to the cards and calls nothing', async () => {
  for (const key of ['', '   ']) {
    const s = setup(() => { throw new Error('must not be called'); }, key);
    await tick();
    assert.equal(s.calls.length, 0);
    assert.match(s.host.innerHTML, /<h1 id="ws-title" tabindex="-1">/);
    assert.match(text(s.host.innerHTML), /only inside Jira/);
    assert.match(text(s.host.innerHTML), /Takeover/);
    assert.match(s.host.innerHTML, /href="#review-cards"/);
    assert.doesNotMatch(s.host.innerHTML, /<form|<input|KAFKA-/);
  }
});

test('inside Forge the list loads by itself while the ticket form is already usable', async () => {
  const gate = deferred<Reply>();
  const s = setup(() => gate.promise);
  assert.deepEqual(s.calls, [{ op: 'list' }]);
  assert.match(s.host.innerHTML, /<h1 id="ws-title" tabindex="-1">[^<]*KAFKA/);
  assert.match(text(s.host.innerHTML), /Loading shared tests/);
  assert.match(s.host.innerHTML, /<form[^>]*data-form="ticket"/);
  gate.resolve({ ok: true, tests: [saved()] });
  await tick();
  assert.doesNotMatch(text(s.host.innerHTML), /Loading shared tests/);
});

test('the team list shows ticket, component, reason and date, each opening the test', async () => {
  const s = setup(() => ({ ok: true, tests: [saved('KAFKA-9', 'streams', 'Owned by streams', '2026-12-10T09:30:00Z')] }));
  await tick();
  const t = text(s.host.innerHTML);
  assert.match(t, /KAFKA-9/);
  assert.match(t, /Streams/);
  assert.match(t, /Owned by streams/);
  assert.match(t, /10 Dec 2026/);
  assert.match(s.host.innerHTML, /data-act="open"[^>]*data-key="KAFKA-9"/);
  assert.match(s.host.innerHTML, /data-act="refresh"/);
});

test('an empty list explains what a shared test is instead of drawing a table', async () => {
  const s = setup(() => ({ ok: true, tests: [] }));
  await tick();
  assert.match(text(s.host.innerHTML), /No shared tests yet/);
  assert.doesNotMatch(s.host.innerHTML, /data-act="open"/);
});

test('every failure of the list is an alert with a way to retry: refusal, bad shape, rejection, non-Error', async () => {
  const replies: Array<() => unknown> = [
    () => ({ ok: false, error: 'Jira is unreachable' }),
    () => ({ ok: true, tests: 'nope' }),
    () => ({ ok: true, tests: [{ key: 1 }] }),
    () => null,
    () => Promise.reject(new Error('Network down')),
    () => Promise.reject('boom'),
    () => { throw new Error('invoke threw'); },
  ];
  for (const reply of replies) {
    const s = setup(reply);
    await tick();
    assert.match(s.host.innerHTML, /role="alert"/, String(reply));
    assert.match(s.host.innerHTML, /data-act="refresh"/);
  }
  const s = setup(() => ({ ok: false, error: 'Jira is unreachable' }));
  await tick();
  assert.match(text(s.host.innerHTML), /Jira is unreachable/);
});

test('data from Jira never becomes markup', async () => {
  const evil = '<img src=x onerror="alert(1)">';
  const s = setup((p) => p.op === 'list'
    ? { ok: true, tests: [saved('K-1', 'a"><script>', evil)] }
    : { ok: true, ticket: ticket({ key: 'K-1', title: evil, teams: ['x"><b>'], from: evil, to: '<i>' }) });
  await tick();
  s.click('open', { key: 'K-1' });
  await tick();
  assert.doesNotMatch(s.host.innerHTML, /<img|<script|<b>|<i>/);
  assert.match(text(s.host.innerHTML), /onerror/);
});

test('inspect: a key is normalised and validated before anything is sent', async () => {
  const s = setup((p) => (p.op === 'inspect' ? { ok: true, ticket: ticket() } : { ok: true, tests: [] }));
  await tick();
  s.type('ticket', '12');
  const prevented = s.submit('ticket');
  assert.equal(prevented(), true);
  assert.equal(s.calls.length, 1, 'only the list call');
  assert.match(s.host.innerHTML, /aria-invalid="true"/);
  assert.match(text(s.host.innerHTML), /KAFKA-12/);
  s.type('ticket', ' kafka-12 ');
  s.submit('ticket');
  await tick();
  assert.deepEqual(s.calls[1], { op: 'inspect', key: 'KAFKA-12' });
});

test('an inspected ticket shows its current title and the components to choose from', async () => {
  const s = await withTicket();
  const t = text(s.host.innerHTML);
  assert.match(t, /KAFKA-12/);
  assert.match(t, /Consumer stalls after rebalance/);
  assert.match(t, /Current title/);
  assert.match(t, /has not changed component/);
  assert.match(s.host.innerHTML, /<input type="radio" name="team" value="clients"/);
  assert.match(s.host.innerHTML, /<input type="radio" name="team" value="streams"/);
});

test('a ticket that changed component shows the title as Jira knew it just before the change', async () => {
  const s = setup((p) => p.op === 'inspect'
    ? { ok: true, ticket: ticket({ at: '2026-11-03T08:00:00Z', from: 'clients', to: 'streams', title: 'Old wording' }) }
    : { ok: true, tests: [] });
  await tick();
  s.type('ticket', 'KAFKA-12');
  s.submit('ticket');
  await tick();
  const t = text(s.host.innerHTML);
  assert.match(t, /Title just before the change on 3 Nov 2026/);
  assert.match(t, /Old wording/);
  assert.match(t, /Clients to Streams/);
  assert.doesNotMatch(t, /Current title/);
});

test('a ticket without components cannot be saved and says why', async () => {
  const s = setup((p) => p.op === 'inspect' ? { ok: true, ticket: ticket({ teams: [] }) } : { ok: true, tests: [] });
  await tick();
  s.type('ticket', 'KAFKA-12');
  s.submit('ticket');
  await tick();
  assert.match(text(s.host.innerHTML), /no component to choose/i);
  assert.doesNotMatch(s.host.innerHTML, /type="radio"/);
});

test('an inspect failure keeps the typed key and shows the reason', async () => {
  const s = setup((p) => p.op === 'inspect' ? { ok: false, error: 'KAFKA-99 does not exist' } : { ok: true, tests: [] });
  await tick();
  s.type('ticket', 'KAFKA-99');
  s.submit('ticket');
  await tick();
  assert.match(s.host.innerHTML, /role="alert"/);
  assert.match(text(s.host.innerHTML), /KAFKA-99 does not exist/);
  assert.match(s.host.innerHTML, /name="ticket" value="KAFKA-99"/);
});

test('saving explains who sees the test, needs a component and a reason, then reloads the list', async () => {
  const s = await withTicket();
  assert.match(text(s.host.innerHTML), /visible to everyone/i);
  s.submit('proposal');
  assert.equal(s.calls.filter((c) => c.op === 'save').length, 0);
  assert.match(text(s.host.innerHTML), /Choose a component/);
  s.choose('streams');
  s.submit('proposal');
  assert.equal(s.calls.filter((c) => c.op === 'save').length, 0);
  assert.match(text(s.host.innerHTML), /Write the reason/);
  s.type('reason', '  Owned by streams  ');
  s.submit('proposal');
  await tick();
  assert.deepEqual(s.calls.filter((c) => c.op === 'save'), [{ op: 'save', key: 'KAFKA-12', team: 'streams', reason: 'Owned by streams', revision: 'r1' }]);
  assert.deepEqual(s.calls.at(-1), { op: 'list' }, 'the list is reloaded after the save');
  assert.match(text(s.host.innerHTML), /Saved/);
});

test('a refused save keeps what was typed, shows the reason and does not reload the list', async () => {
  const s = await withTicket((p) => (p.op === 'save' ? { ok: false, error: 'The ticket changed. Inspect it again.' } : { ok: true, tests: [] }));
  s.choose('clients');
  s.type('reason', 'Client library bug');
  s.submit('proposal');
  await tick();
  assert.match(text(s.host.innerHTML), /The ticket changed/);
  assert.match(s.host.innerHTML, /role="alert"/);
  assert.match(s.host.innerHTML, /value="clients" checked/);
  assert.match(s.host.innerHTML, /Client library bug<\/textarea>/);
  assert.equal(s.calls.filter((c) => c.op === 'list').length, 1, 'no reload');
});

test('a save whose reload fails still says it was saved, and offers the refresh', async () => {
  let lists = 0;
  const s = await withTicket((p) => {
    if (p.op === 'save') return { ok: true };
    if (p.op === 'list') return ++lists === 1 ? { ok: true, tests: [] } : { ok: false, error: 'Jira is slow' };
    return { ok: true };
  });
  s.choose('clients');
  s.type('reason', 'Client library bug');
  s.submit('proposal');
  await tick();
  const t = text(s.host.innerHTML);
  assert.match(t, /Saved/);
  assert.match(t, /could not be refreshed/);
  assert.match(t, /Jira is slow/);
});

test('a second click while a save is running sends nothing more', async () => {
  const gate = deferred<Reply>();
  const s = await withTicket((p) => (p.op === 'save' ? gate.promise : { ok: true, tests: [] }));
  s.choose('clients');
  s.type('reason', 'Client library bug');
  s.submit('proposal');
  s.submit('proposal');
  s.click('check');
  assert.equal(s.calls.filter((c) => c.op === 'save').length, 1);
  assert.equal(s.calls.filter((c) => c.op === 'check').length, 0);
  assert.match(s.host.innerHTML, /aria-busy="true"/);
  gate.resolve({ ok: true });
  await tick();
  assert.doesNotMatch(s.host.innerHTML, /aria-busy="true"/);
});

test('check tests a manual proposal and spells out each verdict in words', async () => {
  const verdicts = {
    pass: /Pass/,
    blocked: /Blocked/,
    untested: /Untested/,
  } as const;
  for (const [verdict, expected] of Object.entries(verdicts)) {
    const s = await withTicket((p) => (p.op === 'check' ? { ok: true, verdict } : { ok: true, tests: [] }));
    s.click('check');
    assert.equal(s.calls.filter((c) => c.op === 'check').length, 0, 'a component is needed first');
    assert.match(text(s.host.innerHTML), /Choose a component/);
    s.choose('streams');
    s.click('check');
    await tick();
    assert.deepEqual(s.calls.at(-1), { op: 'check', key: 'KAFKA-12', team: 'streams' });
    const t = text(s.host.innerHTML);
    assert.match(t, expected, verdict);
    assert.match(t, /Streams/);
  }
});

test('check with an unknown verdict or a refusal is an error, never a pass', async () => {
  for (const reply of [{ ok: true, verdict: 'maybe' }, { ok: true }, { ok: false, error: 'No tests to check against' }]) {
    const s = await withTicket((p) => (p.op === 'check' ? reply : { ok: true, tests: [] }));
    s.choose('streams');
    s.click('check');
    await tick();
    assert.match(s.host.innerHTML, /role="alert"/);
    assert.doesNotMatch(text(s.host.innerHTML), /Pass/);
  }
});

test('opening a test inspects its ticket and fills in the component and reason it was saved with', async () => {
  const s = setup((p) => p.op === 'inspect'
    ? { ok: true, ticket: ticket({ key: 'KAFKA-9' }) }
    : { ok: true, tests: [saved('KAFKA-9', 'streams', 'Owned by streams')] });
  await tick();
  s.click('open', { key: 'KAFKA-9' });
  await tick();
  assert.deepEqual(s.calls.at(-1), { op: 'inspect', key: 'KAFKA-9' });
  assert.match(s.host.innerHTML, /value="streams" checked/);
  assert.match(s.host.innerHTML, /Owned by streams<\/textarea>/);
});

test('refresh asks for the list again', async () => {
  const s = setup(() => ({ ok: true, tests: [] }));
  await tick();
  s.click('refresh');
  await tick();
  assert.deepEqual(s.calls, [{ op: 'list' }, { op: 'list' }]);
});

test('a second inspection asked while one is running is refused, so replies cannot cross', async () => {
  const first = deferred<Reply>();
  const second = deferred<Reply>();
  const queue = [first, second];
  const s = setup((p) => (p.op === 'inspect' ? queue.shift()!.promise : { ok: true, tests: [] }));
  await tick();
  s.click('open', { key: 'KAFKA-1' });
  await tick();
  assert.match(s.host.innerHTML, /aria-busy="true"/);
  s.click('open', { key: 'KAFKA-2' });
  assert.equal(s.calls.filter((c) => c.op === 'inspect').length, 1);
  first.resolve({ ok: true, ticket: ticket({ key: 'KAFKA-1' }) });
  await tick();
  assert.match(text(s.host.innerHTML), /KAFKA-1/);
});

test('mounting again on the same host drops the old listeners and ignores the old replies', async () => {
  const gate = deferred<Reply>();
  const s = setup(() => gate.promise);
  const before = s.listeners.length;
  s.mount();
  assert.equal(s.listeners.length, before, 'the first mount released its listeners');
  gate.resolve({ ok: true, tests: [saved('KAFKA-7')] });
  await tick();
  assert.equal((s.host.innerHTML.match(/data-key="KAFKA-7"/g) ?? []).length, 1, 'drawn once, not once per mount');
});

test('a failed focus target never breaks a render', async () => {
  const s = setup(() => ({ ok: true, tests: [] }));
  s.host.querySelector = () => null as never;
  await tick();
  assert.doesNotThrow(() => s.click('refresh'));
  await tick();
});

test('controls are real controls: labelled fields, 44px-class buttons by class, a live status region', async () => {
  const s = await withTicket();
  const html = s.host.innerHTML;
  assert.match(html, /<label for="pj-key"/);
  assert.match(html, /<fieldset[^>]*>\s*<legend/);
  assert.match(html, /<label for="pj-reason"/);
  assert.match(html, /role="status"/);
  assert.match(html, /maxlength="500"/);
  assert.doesNotMatch(html, /onclick=|style=/);
});

test('a list reply that lands after a newer one (the save reload) is dropped', async () => {
  const older = deferred<Reply>();
  const lists = [older.promise, Promise.resolve({ ok: true, tests: [saved('KAFKA-2')] })];
  const s = setup((p) => {
    if (p.op === 'list') return lists.shift()!;
    return p.op === 'inspect' ? { ok: true, ticket: ticket() } : { ok: true };
  });
  s.type('ticket', 'KAFKA-12');
  s.submit('ticket');
  await tick();
  s.choose('streams');
  s.type('reason', 'Owned by streams');
  s.submit('proposal');
  await tick();
  older.resolve({ ok: true, tests: [saved('KAFKA-1')] });
  await tick();
  assert.match(s.host.innerHTML, /data-key="KAFKA-2"/);
  assert.doesNotMatch(s.host.innerHTML, /data-key="KAFKA-1"/);
});

test('focus follows the work: the ticket title after an inspection, the first missing field after a refused save', async () => {
  const s = await withTicket();
  assert.equal(s.focused.at(-1), '#pj-ticket-title');
  s.submit('proposal');
  assert.equal(s.focused.at(-1), '#pj-team-0');
  s.choose('streams');
  s.submit('proposal');
  assert.equal(s.focused.at(-1), '#pj-reason');
});

test('current graph links are optional, escaped and kept separate from historical context', async () => {
  const graph={ok:true,blockedBy:[{key:'PAY-2',summary:'Fix <retry>'}],goals:[{name:'Reliable charges'}]};
  const s=setup(p=>p.op==='inspect'?{ok:true,ticket:ticket(),graph}:{ok:true,tests:[]});
  await tick();
  s.type('ticket','KAFKA-12'); s.submit('ticket'); await tick();
  assert.match(text(s.host.innerHTML),/Current links/);
  assert.match(text(s.host.innerHTML),/PAY-2/);
  assert.match(text(s.host.innerHTML),/Reliable charges/);
  assert.doesNotMatch(s.host.innerHTML,/<retry>/);
});

test('the supervision loop gets its own region and the same project call, and both sides refresh each other', async () => {
  const seen: { key: string; refreshed: number; notify?: () => void; region?: unknown } = { key: '', refreshed: 0 };
  const loop: LoopMount = (region, invoke, key, onTestsChanged) => {
    Object.assign(seen, { key, region, notify: onTestsChanged });
    void invoke({ op: 'routing' });
    return { refresh: () => { seen.refreshed += 1; } };
  };
  const base: Handler = (p) => (p.op === 'inspect' ? { ok: true, ticket: ticket() } : p.op === 'save' ? { ok: true, ticket: ticket({ revision: 'r2' }), tests: [] } : { ok: true, tests: [] });
  const s = setup(base, 'KAFKA', loop);
  await tick();
  assert.equal(seen.key, 'KAFKA');
  assert.ok(seen.region, 'the loop region exists in the page skeleton');
  assert.deepEqual(s.calls.map((c) => c.op).sort(), ['list', 'routing']);
  seen.notify!();
  await tick();
  assert.equal(s.calls.filter((c) => c.op === 'list').length, 2, 'a test saved in the loop reloads the team tests');
  s.type('ticket', 'KAFKA-12');
  s.submit('ticket');
  await tick();
  s.choose('streams');
  s.type('reason', 'Owned by streams');
  s.submit('proposal');
  await tick();
  assert.equal(seen.refreshed, 1, 'a test saved in the ticket form refreshes the loop');
  assert.match(text(s.host.innerHTML), /Routing review for KAFKA/);
});

test('sample mode shows the ShopFlow walkthrough, without the public demo reload line, and tells the loop', async () => {
  const seen: unknown[] = [];
  const loop: LoopMount = (_region, _invoke, _key, _changed, options) => { seen.push(options); return { refresh: () => {} }; };
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', loop, { sample: true });
  assert.match(text(s.host.innerHTML), /ShopFlow sample review/);
  await tick();
  // The steps themselves are the loop's walkthrough (project-loop.test.ts); the header only introduces them.
  assert.match(text(s.host.innerHTML), /Which past routing decisions would this change break\? .*Six fictitious tickets\. The walkthrough below/);
  assert.doesNotMatch(text(s.host.innerHTML), /Reload to reset|Each choice becomes a shared test/);
  assert.deepEqual(seen, [{ sample: true }]);
});

test('a real project keeps its Jira copy and tells the loop it is not a sample', async () => {
  const seen: unknown[] = [];
  const loop: LoopMount = (_region, _invoke, _key, _changed, options) => { seen.push(options); return { refresh: () => {} }; };
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', loop);
  await tick();
  assert.match(text(s.host.innerHTML), /Each choice becomes a shared test/);
  assert.deepEqual(seen, [{ sample: false }]);
});

const active = { term: 'rebalance', team: 'streams', id: 'a1', at: '2026-12-12T10:00:00Z' };

test('a ticket recommendation is requested by key and never fills in a reviewer’s choice', async () => {
  const ui = await withTicket(() => ({ ok: true, source: 'rule', team: 'streams', matches: [active] }));
  assert.match(ui.host.innerHTML, /data-act="suggest-ticket"/);
  ui.click('suggest-ticket');
  await tick();
  assert.deepEqual(ui.calls.at(-1), { op: 'suggest', key: 'KAFKA-12' });
  assert.match(text(ui.host.innerHTML), /from an approved rule.*rebalance/);
  assert.doesNotMatch(ui.host.innerHTML, / checked/);
  assert.equal(ui.focused.at(-1), '#pj-advice');
});

test('ticket check attributes decisions to the correct rule, never to a fabricated shared test', async () => {
  const ui = await withTicket(() => ({ ok: true, verdict: 'blocked', source: 'rule', team: 'streams', matches: [active] }));
  ui.choose('clients');
  ui.click('check');
  await tick();
  assert.match(text(ui.host.innerHTML), /Blocked.*approved rule.*rebalance/);
  assert.doesNotMatch(text(ui.host.innerHTML), /contradicts a shared test/);
});

test('conflicts ask for human review and a failed recheck clears the old recommendation', async () => {
  const replies = [
    { ok: true, source: 'conflict', team: null, matches: [active, { ...active, id: 'a2', term: 'consumer', team: 'clients' }] },
    { ok: false, error: 'Access denied' },
  ];
  const ui = await withTicket(p => p.op === 'suggest' ? replies.shift() : { ok: true, tests: [] });
  ui.click('suggest-ticket');
  await tick();
  assert.match(text(ui.host.innerHTML), /rules disagree/);
  ui.click('suggest-ticket');
  await tick();
  assert.match(text(ui.host.innerHTML), /Access denied/);
  assert.doesNotMatch(text(ui.host.innerHTML), /rules disagree/);
});

test('a proposal whose origin is malformed cannot be labelled a pass', async () => {
  const ui = await withTicket(() => ({ ok: true, verdict: 'pass', source: 'rule', team: 'clients', matches: [active] }));
  ui.choose('clients');
  ui.click('check');
  await tick();
  assert.match(ui.host.innerHTML, /role="alert"/);
  assert.doesNotMatch(text(ui.host.innerHTML), /Pass\./);
});

// ── Governance (JURY-V2): a contributor saves a first test; replacing or retiring one is an administrator's call ──
const protectedTicket = (canManage: boolean, more: Handler = () => ({ ok: true, tests: [] })) => {
  const test = saved('KAFKA-12', 'streams', 'Owned by streams');
  const s = setup((p) => p.op === 'inspect' ? { ok: true, ticket: ticket(), tests: [test], canManage } : more(p));
  return { s, test };
};
async function open(s: ReturnType<typeof setup>) {
  await tick();
  s.type('ticket', 'KAFKA-12');
  s.submit('ticket');
  await tick();
}

test('a contributor sees who protects a ticket and cannot replace its test or retire it', async () => {
  const { s } = protectedTicket(false);
  await open(s);
  assert.match(text(s.host.innerHTML), /KAFKA-12 already has a shared test\. Only a project administrator can replace or retire it\./);
  assert.match(s.host.innerHTML, /id="pj-save" aria-disabled="true"/);
  assert.doesNotMatch(s.host.innerHTML, /data-act="retire-open"/);
  s.submit('proposal');
  await tick();
  assert.equal(s.calls.filter((c) => c.op === 'save').length, 0);
  assert.match(s.host.innerHTML, /id="pj-check"(?! aria-disabled)/, 'checking a proposal stays open to everyone');
});

test('an administrator retires a test after confirming with a reason, then the ticket and the list reload', async () => {
  let retired = false;
  const s = setup((p) => {
    if (p.op === 'inspect') return { ok: true, ticket: ticket({ revision: retired ? 'r2' : 'r1' }), tests: retired ? [] : [saved('KAFKA-12')], canManage: true };
    if (p.op === 'retireTest') { retired = true; return { ok: true }; }
    return { ok: true, tests: retired ? [] : [saved('KAFKA-12')] };
  });
  await open(s);
  assert.match(s.host.innerHTML, /data-act="retire-open"/);
  s.click('retire-open');
  assert.equal(s.focused.at(-1), '#pj-retire-reason');
  assert.match(text(s.host.innerHTML), /Retire the shared test of KAFKA-12\? Checks and recommendations stop using it\. Jira is not changed\./);
  s.click('retire-confirm');
  await tick();
  assert.equal(s.calls.filter((c) => c.op === 'retireTest').length, 0, 'no retirement without a reason');
  assert.match(text(s.host.innerHTML), /Write why this test no longer applies\./);
  s.type('retire-reason', '  Ticket moved to another project  ');
  s.click('retire-confirm');
  await tick(); await tick();
  assert.deepEqual(s.calls.filter((c) => c.op === 'retireTest'), [{ op: 'retireTest', key: 'KAFKA-12', revision: 'r1', reason: 'Ticket moved to another project' }]);
  const after = s.calls.slice(s.calls.findIndex((c) => c.op === 'retireTest') + 1).map((c) => c.op);
  assert.ok(after.includes('inspect') && after.includes('list'), 'the ticket and the list are read again');
  assert.match(text(s.host.innerHTML), /Retired\. KAFKA-12 no longer has a shared test\./);
  assert.doesNotMatch(s.host.innerHTML, /data-act="retire-open"/);
});

test('cancelling a retirement sends nothing and gives the focus back; a refusal is shown in place', async () => {
  const { s } = protectedTicket(true, (p) => p.op === 'retireTest' ? { ok: false, error: 'Only a project administrator can retire a shared test.' } : { ok: true, tests: [] });
  await open(s);
  s.click('retire-open');
  s.click('retire-cancel');
  assert.equal(s.focused.at(-1), '[data-act="retire-open"]');
  assert.doesNotMatch(s.host.innerHTML, /data-act="retire-confirm"/);
  s.click('retire-open');
  s.type('retire-reason', 'Obsolete');
  s.click('retire-confirm');
  await tick();
  assert.match(text(s.host.innerHTML), /The test was not retired: Only a project administrator can retire a shared test\./);
  assert.equal(s.focused.at(-1), '#pj-retire-msg');
  assert.match(s.host.innerHTML, /data-act="retire-confirm"/, 'the confirmation stays open to try again');
});

test('the team list names who saved a test when the server says so', async () => {
  const s = setup(() => ({ ok: true, tests: [{ ...saved(), actor: 'Member a1b2c3' }, saved('KAFKA-10')] }));
  await tick();
  assert.match(text(s.host.innerHTML), /Owned by streams .*Member a1b2c3/);
  const bad = setup(() => ({ ok: true, tests: [{ ...saved(), actor: 42 }] }));
  await tick();
  assert.match(text(bad.host.innerHTML), /could not be loaded/);
});

test('the page states its promise before the walkthrough', () => {
  const sample = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true });
  assert.match(text(sample.host.innerHTML), /ShopFlow sample review Which past routing decisions would this change break\?/);
  const real = setup(() => ({ ok: true, tests: [] }), 'PAY');
  assert.match(text(real.host.innerHTML), /Routing review for PAY Which past routing decisions would this change break\?/);
});

test('the public demo says on its first screen that it is a Jira Cloud app on Forge, with links to Jira screenshots and replay results', () => {
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: true });
  const page = text(s.host.innerHTML);
  assert.match(page, /^ ?Takeover for Jira Cloud · Built on Forge See it in Jira See replay results New tabs keep your decisions here\. You changed your AI agent’s instructions/);
  assert.match(page, /Try a routing rule in ShopFlow Sample tickets · Six fictitious tickets/);
  assert.match(s.host.innerHTML, /<a [^>]*href="\.\/jira\.html"[^>]*>See it in Jira<\/a>/);
  assert.match(s.host.innerHTML, /<a [^>]*href="\.\/impact\.html"[^>]*>See replay results<\/a>/);
});

test('the public demo opens the gallery and the results in a new isolated tab, said in words, so the decisions stay', () => {
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: true });
  const proof = /<p class="project-proof">(.*?)<\/p>/s.exec(s.host.innerHTML)?.[1] ?? '';
  const links = [...proof.matchAll(/<a ([^>]*)>/g)].map(([, attrs = '']) => attrs);
  assert.deepEqual(links.map(attrs => /href="([^"]*)"/.exec(attrs)?.[1]), ['./jira.html', './impact.html']);
  for (const attrs of links) {
    assert.match(attrs, /target="_blank"/);
    assert.match(attrs, /rel="noopener"/);
    assert.match(attrs, /aria-describedby="pj-proof-note"/);
  }
  assert.match(text(proof), /New tabs keep your decisions here\./);
  assert.match(proof, /id="pj-proof-note"/);
});

test('inside Jira and in a sample review outside the public demo, the page links to neither the gallery nor the replay results', () => {
  for (const options of [{ sample: true, publicDemo: false }, { publicDemo: false }]) {
    const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, options);
    assert.doesNotMatch(s.host.innerHTML, /jira\.html|impact\.html|Built on Forge/);
  }
});

test('the first screen presents one check, with a routing rule and a recorded agent replay as two examples of it', () => {
  const pages = [
    setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: true }),
    setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: false }),
    setup(() => ({ ok: true, tests: [] }), 'PAY', undefined, { publicDemo: false }),
  ].map((s) => text(/<header class="project-head">([\s\S]*?)<\/header>/.exec(s.host.innerHTML)?.[1] ?? ''));
  for (const head of pages.slice(1)) {
    assert.match(head, /Which past routing decisions would this change break\? Saved decisions can block/);
    assert.match(head, /a routing rule here or a recorded agent version in Kafka/, 'both are examples of the same check');
    assert.match(head, /No live agent or Jira Automation runs here\./);
    assert.doesNotMatch(head, /your routing agent|agent goes live/);
  }
  assert.match(pages[0]!, /Try a routing rule in ShopFlow Sample tickets · Six fictitious tickets, not a Jira site\./, 'the demo still says it is not Jira');
});

// ── The recorded Kafka case on the public page (JURY-9822a23, priority 2) ──
const kafkaCard = (html: string) => /<aside class="project-kafka"[\s\S]*?<\/aside>/.exec(html)?.[0] ?? '';

test('the public demo shows that Version B scores higher yet breaks a ticket, and that protecting it blocks B', async () => {
  const { recordedRouting } = await import('./routing-data.ts');
  const { correct, evaluate, initialState, recordedVersion } = await import('./decision.ts');
  // Recounted here from the recording, so the card cannot carry a typed figure.
  const cases = recordedRouting.cases;
  const matches = (i: 0 | 1) => cases.filter((c) => c.answers[i] === c.jira).length;
  const broken = cases.filter((c) => c.answers[0] === c.jira && c.answers[1] !== c.jira);
  assert.deepEqual([matches(0), matches(1), cases.length, broken.map((c) => c.issueKey)], [37, 39, 49, ['KAFKA-21244']]);
  const guarded = broken.reduce((s, c) => correct(s, { issueKey: c.issueKey, team: c.jira, reason: 'Protected' }), initialState());
  assert.deepEqual(evaluate(guarded, recordedVersion('B')).conflicts, ['KAFKA-21244'], 'the engine blocks B once the ticket is protected');

  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: true });
  const card = kafkaCard(s.host.innerHTML);
  assert.ok(card, 'the Kafka case is drawn on the public page');
  assert.match(card, /aria-labelledby="pj-kafka-title"/);
  const words = text(card);
  assert.match(words, /Real Kafka tickets · recorded 9 Dec 2026/);
  assert.match(words, /Version B scores higher, yet breaks KAFKA-21244/);
  assert.match(words, /Version A 37\/49 Version B 39\/49 \+2/);
  assert.match(words, /Save KAFKA-21244 as a test and Version B is blocked\./);
  assert.match(card, /<a [^>]*href="#home"[^>]*>Open the Kafka case/);
  const head = /<header class="project-head[^"]*">([\s\S]*?)<\/header>/.exec(s.host.innerHTML)?.[1] ?? '';
  assert.ok(!head.includes(card) && s.host.innerHTML.indexOf(card) > s.host.innerHTML.indexOf('data-region="loop"'));
});

test('inside Jira and in a sample review outside the public demo, the Kafka case card is not drawn', () => {
  for (const options of [{ sample: true, publicDemo: false }, { publicDemo: false }]) {
    const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, options);
    assert.equal(kafkaCard(s.host.innerHTML), '');
  }
});

// ── The local Qwen replay (V11) comes first on the public home, then the walkthrough and Kafka case ──
const qwenCard = (html: string) => /<aside class="project-qwen"[\s\S]*?<\/aside>/.exec(html)?.[0] ?? '';

test('the public home shows the SHOP-6 Qwen replay before the Kafka case, and keeps the Kafka link and the walkthrough', async () => {
  const { qwenCaseView } = await import('./qwen-case.ts');
  const looped: string[] = [];
  const loop: LoopMount = (region) => { looped.push('mounted'); region.innerHTML = '<p>walkthrough</p>'; return { refresh: () => {} }; };
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', loop, { sample: true, publicDemo: true });
  const html = s.host.innerHTML;
  const head = /<header class="project-head[^"]*">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? '';
  const qwen = qwenCard(html);
  assert.equal(qwen, qwenCaseView(), 'the page draws the shared module, not its own copy');
  assert.ok(head.includes(qwen) && html.indexOf(qwen) < html.indexOf(kafkaCard(html)));
  assert.equal(html.match(/id="ws-title"/g)?.length, 1);
  assert.match(kafkaCard(html), /href="#home"[^>]*>Open the Kafka case/);
  assert.deepEqual(looped, ['mounted']);
  assert.ok(html.indexOf('walkthrough') > html.indexOf('</header>'));
});

test('inside Jira and in a sample review outside the public demo, the Qwen card is not drawn', () => {
  for (const options of [{ sample: true, publicDemo: false }, { publicDemo: false }]) {
    const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, options);
    assert.equal(qwenCard(s.host.innerHTML), '');
    assert.doesNotMatch(s.host.innerHTML, /project-cases/);
  }
});

test('the public demo header says once that decisions stay in this tab', () => {
  const s = setup(() => ({ ok: true, tests: [] }), 'SHOP', undefined, { sample: true, publicDemo: true });
  const head = text(/<header class="project-head[^"]*">([\s\S]*?)<\/header>/.exec(s.host.innerHTML)?.[1] ?? '');
  assert.equal(head.match(/your decisions/g)?.length, 1, head);
  assert.match(head, /Six fictitious tickets, not a Jira site\. Reload to reset\./);
});

test('the tab title and description ask the same question as the page', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(/<title>([^<]*)<\/title>/.exec(html)?.[1], 'Takeover: which past routing decisions would this change break?');
  const description = /<meta name="description" content="([^"]*)">/.exec(html)?.[1] ?? '';
  assert.match(description, /routing rule/);
  assert.match(description, /recorded agent answers/);
  assert.match(description, /past Jira decisions/);
  assert.doesNotMatch(description, /goes live/);
});

// ── Export for CI: administrators only, on request, ticket keys and expected components only ──
const exported = (tests: unknown = [{ key: 'SHOP-1', expected: 'Notifications' }], extra: Record<string, unknown> = {}) =>
  ({ ok: true, data: { schema: 'takeover-tests/v1', project: 'SHOP', tests, ...extra } });
/** A SHOP page whose list says whether this person may manage, answering `exportTests` with `reply`. */
async function exportPage(canManage: unknown, reply: Handler = () => exported(), options?: { sample?: boolean; publicDemo?: boolean }) {
  const s = setup((p) => p.op === 'exportTests' ? reply(p) : { ok: true, tests: [saved('SHOP-1')], ...(canManage === undefined ? {} : { canManage }) }, 'SHOP', undefined, options);
  await tick();
  return s;
}
const exportBlock = (html: string) => /<div class="project-export[^"]*"[\s\S]*$/.exec(html)?.[0] ?? '';

test('the CI export is offered only when the server says explicitly that this person can manage', async () => {
  for (const canManage of [undefined, false, 'true', 1]) {
    const s = await exportPage(canManage);
    assert.doesNotMatch(s.host.innerHTML, /data-act="export-tests"/, `hidden for canManage=${String(canManage)}`);
  }
  for (const options of [undefined, { sample: true }, { sample: true, publicDemo: true }]) {
    const s = await exportPage(true, undefined, options);
    assert.match(s.host.innerHTML, /<button type="button" class="[^"]*" id="pj-export" data-act="export-tests">Export tests for CI<\/button>/);
    assert.equal(s.calls.filter((c) => c.op === 'exportTests').length, 0, 'nothing is exported without a click');
  }
});

test('an administrator seen on an inspected ticket gets the export; a later refusal of the role hides it', async () => {
  let manage = true;
  const s = setup((p) => p.op === 'inspect' ? { ok: true, ticket: ticket(), tests: [], canManage: true } : { ok: true, tests: [], canManage: manage });
  await tick();
  assert.match(s.host.innerHTML, /data-act="export-tests"/);
  manage = false;
  s.click('refresh');
  await tick();
  assert.doesNotMatch(s.host.innerHTML, /data-act="export-tests"/);
  const old = setup((p) => p.op === 'inspect' ? { ok: true, ticket: ticket(), tests: [] } : { ok: true, tests: [] });
  await open(old);
  assert.doesNotMatch(old.host.innerHTML, /data-act="export-tests"/, 'an older server without governance does not unlock it');
  const admin = setup((p) => p.op === 'inspect' ? { ok: true, ticket: ticket(), tests: [], canManage: true } : { ok: true, tests: [] });
  await open(admin);
  assert.match(admin.host.innerHTML, /data-act="export-tests"/);
});

test('exporting calls the resolver once and shows the file, what it holds, the manual copy and the CI command', async () => {
  const gate = deferred<Reply>();
  const s = await exportPage(true, () => gate.promise);
  s.click('export-tests');
  s.click('export-tests');
  assert.deepEqual(s.calls.filter((c) => c.op === 'exportTests'), [{ op: 'exportTests' }]);
  assert.match(s.host.innerHTML, /id="pj-export" data-act="export-tests" aria-disabled="true">Exporting…/);
  gate.resolve(exported([{ key: 'SHOP-1', expected: 'Notifications' }, { key: 'SHOP-4', expected: 'Payments' }]));
  await tick();
  const block = exportBlock(s.host.innerHTML);
  const words = text(block);
  assert.match(words, /takeover-tests\.json · 2 tests/);
  assert.match(words, /Only ticket keys and expected components/);
  assert.match(words, /no titles, reasons or names/);
  assert.match(words, /Takeover uploads nothing/);
  assert.match(words, /active\.json/);
  assert.match(words, /candidate\.json/);
  assert.match(words, /your own agent/);
  assert.match(block, /<code[^>]*>node scripts\/check-routing\.mjs --shared takeover-tests\.json active\.json candidate\.json<\/code>/);
  assert.match(block, /<details[^>]*><summary>No file\? Copy the JSON<\/summary>/);
  const area = /<textarea[^>]*id="pj-export-json"[^>]*readonly[^>]*>([\s\S]*?)<\/textarea>/.exec(block)?.[1] ?? '';
  const json = JSON.parse(area.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))));
  assert.deepEqual(json, { schema: 'takeover-tests/v1', project: 'SHOP', tests: [{ key: 'SHOP-1', expected: 'Notifications' }, { key: 'SHOP-4', expected: 'Payments' }] });
  assert.match(block, /<label for="pj-export-json">/);
  assert.equal(s.focused.at(-1), '#pj-export-msg');
  assert.match(block, /id="pj-export-msg" tabindex="-1" role="status"/);
});

test('outside a browser the download cannot start, so the manual copy opens by itself', async () => {
  const s = await exportPage(true);
  s.click('export-tests');
  await tick();
  assert.match(exportBlock(s.host.innerHTML), /<details open/);
});

test('a reply outside the contract or a refusal exports nothing and says why', async () => {
  const bad: Reply[] = [
    { ok: false, error: 'Only a project administrator can export tests.' },
    { ok: true, data: { schema: 'takeover-tests/v2', project: 'SHOP', tests: [] } },
    exported(undefined, { project: 'PAY' }),
    exported(undefined, { owner: 'someone' }),
    exported([{ key: 'SHOP-1', expected: 'Notifications', reason: 'Owned by Alice' }]),
    exported([{ key: 'shop-1', expected: 'Notifications' }]),
    exported([{ key: 'PAY-1', expected: 'Notifications' }]),
    exported([{ key: 'SHOP-1', expected: 'Notifications' }, { key: 'SHOP-1', expected: 'Payments' }]),
    exported([{ key: 'SHOP-1', expected: '' }]),
    exported([{ key: 'SHOP-1', expected: 42 }]),
    exported('SHOP-1'),
    { ok: true, tests: [] },
  ];
  for (const reply of bad) {
    const s = await exportPage(true, () => reply);
    s.click('export-tests');
    await tick();
    const block = exportBlock(s.host.innerHTML);
    assert.match(block, /role="alert"/, JSON.stringify(reply));
    assert.doesNotMatch(block, /<textarea|Owned by Alice|check-routing/, JSON.stringify(reply));
    assert.equal(s.focused.at(-1), '#pj-export-msg');
  }
  const refused = await exportPage(true, () => bad[0]);
  refused.click('export-tests');
  await tick();
  assert.match(text(refused.host.innerHTML), /No file was exported: Only a project administrator can export tests\./);
});

test('an empty export says there is nothing to check yet instead of offering an empty file', async () => {
  const s = await exportPage(true, () => exported([]));
  s.click('export-tests');
  await tick();
  const block = exportBlock(s.host.innerHTML);
  assert.match(text(block), /No shared tests to export yet/);
  assert.doesNotMatch(block, /<textarea|check-routing/);
});

test('closing the export gives the focus back to its button, and a late reply after closing is ignored', async () => {
  const s = await exportPage(true);
  s.click('export-tests');
  await tick();
  s.click('export-close');
  assert.equal(s.focused.at(-1), '#pj-export');
  assert.doesNotMatch(s.host.innerHTML, /pj-export-msg/);
  const gate = deferred<Reply>();
  const late = await exportPage(true, () => gate.promise);
  late.click('export-tests');
  late.click('export-close');
  gate.resolve(exported());
  await tick();
  assert.doesNotMatch(late.host.innerHTML, /pj-export-msg/);
  assert.match(late.host.innerHTML, /id="pj-export" data-act="export-tests">Export tests for CI/);
});

test('a list refresh keeps the export result on screen', async () => {
  const s = await exportPage(true);
  s.click('export-tests');
  await tick();
  s.click('refresh');
  await tick();
  assert.match(exportBlock(s.host.innerHTML), /pj-export-json/);
});
