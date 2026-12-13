// First screen of a Jira project with no routing decision yet: welcome, sample tickets, setup guide.
// The page and the sample are injected, so these tests see every call that would reach Jira.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountProjectEntry, isEmptyProject, type PageMount } from './project-welcome.ts';
import { shopProject } from '../scripts/shop.mjs';

type Payload = Record<string, unknown>;
type Invoke = (payload: Payload) => Promise<unknown>;
type Fake = { type: string; target?: unknown };

const EMPTY = { ok: true, teams: [], scanned: 0, limit: 50, truncated: false, excluded: 0, decisions: [], patterns: [], history: [] };
const WITH_TEAMS = { ...EMPTY, teams: ['Checkout', 'Payments'] };
const FULL = { ...EMPTY, decisions: [{ key: 'SHOP-1' }] };
const csv = readFileSync(new URL('../fixtures/shop-demo.csv', import.meta.url), 'utf8');

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise<void>((r) => setImmediate(r)); };

function setup(replies: unknown[] | ((p: Payload) => unknown), sample: () => Promise<Invoke> = async () => shopProject(csv) as Invoke) {
  const jira: Payload[] = [];
  const queue = Array.isArray(replies) ? [...replies] : null;
  const invoke: Invoke = async (p) => {
    jira.push(p);
    const next = queue ? queue.shift() : (replies as (p: Payload) => unknown)(p);
    if (next instanceof Error) throw next;
    return next;
  };
  const pages: { host: unknown; invoke: Invoke; key: string; sample: boolean }[] = [];
  const page: PageMount = (host, call, key, options) => { pages.push({ host, invoke: call, key, sample: options.sample }); };
  const listeners: { type: string; fn: (e: Fake) => void }[] = [];
  const focused: string[] = [];
  const child = { innerHTML: 'sample page' };
  let html = '';
  const host = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    addEventListener(type: string, fn: (e: Fake) => void) { listeners.push({ type, fn }); },
    querySelector(selector: string) { return selector === '[data-welcome="page"]' ? child : { focus: () => { focused.push(selector); } }; },
  };
  let samples = 0;
  const loadSample = async () => { samples += 1; return sample(); };
  mountProjectEntry(host as unknown as HTMLElement, invoke, 'SHOP', { page, sample: loadSample });
  const click = (act: string) => {
    const node: Record<string, unknown> = { dataset: { act } };
    node.closest = (s: string) => (s === '[data-act]' ? node : null);
    for (const l of listeners.filter((l) => l.type === 'click')) l.fn({ type: 'click', target: node });
  };
  return { host, child, jira, pages, focused, click, samples: () => samples, read: () => text(html) };
}

test('an empty project is only one with an ok reply, no decision and no rule history', () => {
  assert.equal(isEmptyProject(EMPTY), true);
  assert.equal(isEmptyProject(FULL), false);
  assert.equal(isEmptyProject({ ...EMPTY, history: [{ choice: 'reject' }] }), false);
  assert.equal(isEmptyProject({ ok: false, error: 'Forbidden' }), false);
  assert.equal(isEmptyProject({ ok: true }), false);
  assert.equal(isEmptyProject(null), false);
});

test('empty project: a welcome with two actions replaces the empty counters', async () => {
  const s = setup([EMPTY]);
  assert.match(s.read(), /Reading SHOP/);
  await settle();
  assert.deepEqual(s.jira, [{ op: 'routing' }]);
  assert.equal(s.pages.length, 0);
  assert.match(s.read(), /SHOP has no routed tickets yet/);
  assert.match(s.host.innerHTML, /data-act="welcome-sample"[^>]*>Try with sample tickets</);
  assert.match(s.host.innerHTML, /data-act="welcome-setup"[^>]*>Set up my project</);
  assert.doesNotMatch(s.read(), /To review|Corrected|Confirmed/);
  // Jira just opened the page: the focus stays where the browser put it.
  assert.deepEqual(s.focused, []);
});

test('a project with decisions opens the review page and reuses the first reply instead of asking Jira twice', async () => {
  const s = setup([FULL, { ok: true, tests: [] }]);
  await settle();
  assert.equal(s.pages.length, 1);
  assert.equal(s.pages[0]!.host, s.host);
  assert.equal(s.pages[0]!.sample, false);
  assert.deepEqual(await s.pages[0]!.invoke({ op: 'routing' }), FULL);
  assert.equal(s.jira.length, 1);
  await s.pages[0]!.invoke({ op: 'list' });
  assert.deepEqual(s.jira, [{ op: 'routing' }, { op: 'list' }]);
  // Only the first routing request is served from memory: a refresh reads Jira again.
  await s.pages[0]!.invoke({ op: 'routing' }).catch(() => {});
  assert.equal(s.jira.length, 3);
});

for (const [name, reply] of [['a refusal', { ok: false, error: 'You need Browse projects.' }], ['a throw', new Error('Network down')], ['a malformed reply', { ok: true, decisions: 'x' }]] as const) {
  test(`${name} is never replaced by the sample: the review page shows the error`, async () => {
    const s = setup([reply, reply]);
    await settle();
    assert.equal(s.pages.length, 1);
    assert.equal(s.pages[0]!.sample, false);
    assert.equal(s.samples(), 0);
    assert.doesNotMatch(s.read(), /sample/i);
  });
}

test('sample tickets run ShopFlow in memory: nothing reaches Jira, reset starts over, back reads the real project again', async () => {
  const s = setup([EMPTY, EMPTY]);
  await settle();
  s.click('welcome-sample');
  await settle();
  assert.equal(s.samples(), 1);
  assert.equal(s.pages.length, 1);
  const first = s.pages[0]!;
  assert.equal(first.host, s.child);
  assert.equal(first.sample, true);
  assert.match(s.read(), /Sample tickets/);
  assert.match(s.read(), /Nothing here reads or writes Jira/);
  assert.match(s.host.innerHTML, /data-act="welcome-reset"/);
  assert.match(s.host.innerHTML, /data-act="welcome-back"[^>]*>Back to SHOP</);

  // The public site's engine and its six fictitious tickets, with shared tests kept in memory.
  const routing = await first.invoke({ op: 'routing' }) as { decisions: { key: string; revision: string }[] };
  assert.deepEqual(routing.decisions.map((d) => d.key).sort(), ['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-4', 'SHOP-5', 'SHOP-6']);
  const shop2 = routing.decisions.find((d) => d.key === 'SHOP-2')!;
  assert.equal((await first.invoke({ op: 'save', key: 'SHOP-2', team: 'Payments', reason: 'Payments owns captures.', revision: shop2.revision }) as { ok: boolean }).ok, true);
  assert.equal(((await first.invoke({ op: 'list' })) as { tests: unknown[] }).tests.length, 1);
  assert.deepEqual(s.jira, [{ op: 'routing' }]);

  s.click('welcome-reset');
  await settle();
  assert.equal(s.samples(), 2);
  const second = s.pages[1]!;
  assert.equal(second.sample, true);
  assert.equal(((await second.invoke({ op: 'list' })) as { tests: unknown[] }).tests.length, 0);
  assert.match(s.read(), /Sample reset/);

  s.click('welcome-back');
  await settle();
  assert.deepEqual(s.jira, [{ op: 'routing' }, { op: 'routing' }]);
  assert.match(s.read(), /SHOP has no routed tickets yet/);
  assert.equal(s.pages.length, 2);
});

test('a sample that fails to load says so and stays on the welcome', async () => {
  const s = setup([EMPTY], async () => { throw new Error('chunk failed'); });
  await settle();
  s.click('welcome-sample');
  await settle();
  assert.equal(s.pages.length, 0);
  assert.match(s.read(), /The sample tickets could not be opened: chunk failed/);
  assert.match(s.host.innerHTML, /role="alert"/);
});

test('leaving while the sample loads keeps the welcome', async () => {
  let release!: (v: Invoke) => void;
  const s = setup([EMPTY, EMPTY], () => new Promise<Invoke>((r) => { release = r; }));
  await settle();
  s.click('welcome-sample');
  s.click('welcome-setup');
  release(async () => ({ ok: true }));
  await settle();
  assert.equal(s.pages.length, 0);
  assert.match(s.read(), /Set up SHOP/);
});

test('setup guide: components already there are named, and a re-check stays, errs or opens the review', async () => {
  const s = setup([WITH_TEAMS, WITH_TEAMS, { ok: false, error: 'Jira is unavailable.' }, FULL]);
  await settle();
  s.click('welcome-setup');
  assert.match(s.read(), /Set up SHOP/);
  assert.match(s.read(), /SHOP already has 2 components: Checkout, Payments/);
  assert.match(s.read(), /Component field/);
  assert.match(s.read(), /up to 50 recently updated tickets/);
  assert.ok(s.focused.includes('#wl-setup-title'));

  s.click('welcome-recheck');
  await settle();
  assert.match(s.read(), /Still no SHOP ticket with a component/);
  assert.equal(s.pages.length, 0);

  s.click('welcome-recheck');
  await settle();
  assert.match(s.read(), /SHOP could not be read: Jira is unavailable\./);
  assert.match(s.host.innerHTML, /role="alert"/);
  assert.equal(s.samples(), 0);
  assert.equal(s.pages.length, 0);

  s.click('welcome-recheck');
  await settle();
  assert.equal(s.pages.length, 1);
  assert.equal(s.pages[0]!.sample, false);
  assert.equal(s.jira.length, 4);
});

test('setup guide without components explains where to add them, in English, with the menu names Jira shows in other languages', async () => {
  const s = setup([EMPTY]);
  await settle();
  s.click('welcome-setup');
  const guide = s.read();
  assert.match(guide, /open Project settings, then Components/);
  // Observed in a French Jira (VALIDATION-JIRA-V4 N9): the menu is not called Project settings there.
  assert.match(guide, /Paramètres de l'espace/);
  assert.match(guide, /menu names follow your Jira language/i);
  assert.match(guide, /company-managed/);
  assert.doesNotMatch(guide, /›/);
  s.click('welcome-home');
  assert.match(s.read(), /SHOP has no routed tickets yet/);
  assert.ok(s.focused.includes('#wl-title'));
});
