// Shared tests for one Jira project: pick a ticket, choose its component, save the test, check a proposal.
// Self-contained: the host passes the Forge `invoke` call and the project key, and owns the route and the page frame.
// Three regions are redrawn from state, so a late reply never wipes what the person is typing in another one.
// Governance (JURY-V2): `inspect` says whether this person can manage. Anyone saves the first test of a ticket;
// replacing or retiring it is offered to administrators only. The server enforces it on every call.
import { checkOrigin, describeSuggestion, parseSuggestion, type Advice } from './routing-advice.ts';
import { kafkaCaseView } from './kafka-case.ts';
import { qwenCaseView, wireReplay } from './qwen-case.ts';
import { teamName } from './teams.ts';
import { CI_COMMAND, EXPORT_FILE, downloadJson, exportText, parseExport } from './test-export.ts';

type Payload = Record<string, unknown>;
type Invoke = (payload: Payload) => Promise<unknown>;
type Verdict = 'pass' | 'blocked' | 'untested';
type Ticket = { key: string; title: string; at: string | null; from: string | null; to: string | null; teams: string[]; revision: string };
type SharedTest = { key: string; team: string; reason: string; at: string; actor?: string };
type Reply = { ok: true; body: Record<string, unknown> } | { ok: false; error: string };
/** The CI export panel under the team tests. `started` is false when the download surely could not start. */
type ExportState = { kind: 'closed' } | { kind: 'busy' } | { kind: 'empty' } | { kind: 'failed'; error: string }
  | { kind: 'ready'; json: string; count: number; started: boolean };
type Target = { closest?: (selector: string) => Target | null; dataset?: Record<string, string | undefined>; name?: string; value?: string };

/** One live mount per host: mounting again releases the old listeners and the old replies. */
const mounts = new WeakMap<HTMLElement, AbortController>();
const REASON_MAX = 500;
const KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;
const VERDICT_WORDS: Record<Verdict, string> = { pass: 'Pass', blocked: 'Blocked', untested: 'Untested' };

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const nullableString = (v: unknown): string | null | undefined => (v === null || typeof v === 'string' ? v : undefined);

function parseTicket(v: unknown): Ticket | null {
  const r = record(v);
  if (!r) return null;
  const { key, title, revision, teams } = r;
  const at = nullableString(r.at);
  const from = nullableString(r.from);
  const to = nullableString(r.to);
  if (typeof key !== 'string' || typeof title !== 'string' || typeof revision !== 'string') return null;
  if (at === undefined || from === undefined || to === undefined) return null;
  if (!Array.isArray(teams) || !teams.every((t) => typeof t === 'string')) return null;
  return { key, title, at, from, to, teams: teams as string[], revision };
}

function parseTests(v: unknown): SharedTest[] | null {
  if (!Array.isArray(v)) return null;
  const tests: SharedTest[] = [];
  for (const item of v) {
    const r = record(item);
    if (!r || typeof r.key !== 'string' || typeof r.team !== 'string' || typeof r.reason !== 'string' || typeof r.at !== 'string') return null;
    if (r.actor !== undefined && typeof r.actor !== 'string') return null;
    tests.push({ key: r.key, team: r.team, reason: r.reason, at: r.at, ...(typeof r.actor === 'string' ? { actor: r.actor } : {}) });
  }
  return tests;
}

const UNEXPECTED = 'The app sent a reply this page does not understand.';

/** One call to the backend: a refusal, a bad shape, a rejection and a throw all come back as `{ ok: false }`. */
async function call(invoke: Invoke, payload: Payload): Promise<Reply> {
  try {
    const r = record(await invoke(payload));
    if (r?.ok === true) return { ok: true, body: r };
    if (r?.ok === false) return { ok: false, error: typeof r.error === 'string' && r.error.trim() ? r.error : 'The request failed.' };
    return { ok: false, error: UNEXPECTED };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message ? error.message : 'The request failed. Try again.' };
  }
}

function day(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const component = (t: string) => esc(teamName(t));

function currentLinks(value: unknown): string {
  const graph = record(value);
  if (!graph || graph.ok !== true) return '';
  const section = (label: string, items: unknown) => {
    if (!Array.isArray(items)) return '';
    const rows = items.slice(0,10).map(item => {
      const row = record(item);
      const fields = [row?.key, row?.summary, row?.name, row?.status];
      const text = fields.filter(f => typeof f === 'string').join(' · ');
      return text ? `<li>${esc(text)}</li>` : '';
    }).join('');
    return rows ? `<strong>${label}</strong><ul>${rows}</ul>` : '';
  };
  const groups = [
    section('Blocked by', graph.blockedBy), section('Blocks', graph.blocks),
    section('Parent', [graph.parent]), section('Goals', graph.goals),
  ].join('');
  if (!groups) return '';
  return `<section class="project-links"><h3>Current links in Teamwork Graph</h3>
    <p>These links reflect today’s work. They may have changed since the routing decision.</p>
    ${groups}${graph.partial || graph.truncated ? '<p>Only some links are shown.</p>' : ''}</section>`;
}

type State = {
  links: string;
  tests: SharedTest[] | null; listLoading: boolean; listError: string;
  keyInput: string; keyError: string; keyInvalid: boolean;
  ticket: Ticket | null; team: string; reason: string;
  fieldErrors: { team?: string; reason?: string };
  advice: Advice | null;
  check: { key: string; team: string; verdict: Verdict; origin: string } | null;
  busy: 'inspect' | 'save' | 'check' | 'suggest' | 'retire' | null; busyKey: string;
  notice: string; actionError: string;
  /** The ticket's shared test when it was inspected or saved here, and whether this person may replace or retire it. */
  existing: SharedTest | null; canManage: boolean;
  retireOpen: boolean; retireReason: string; retireError: string;
  /** Only an explicit `canManage: true` from the server unlocks the CI export; an older server never does. */
  admin: boolean; exported: ExportState;
};

function offlineView(): string {
  return `<section class="project project-offline" aria-labelledby="ws-title">
  <h1 id="ws-title" tabindex="-1">Project tests work only inside Jira</h1>
  <p>Open Takeover in an installed Jira project to review routing decisions with your team. You can try the same review process here with recorded Kafka tickets. Your choices stay in this browser.</p>
  <p><a class="btn btn-ink" href="#review-cards">Back to the ticket cards</a></p>
</section>`;
}

const demoBuild = import.meta.env?.MODE === 'demo';

function skeleton(projectKey: string, sample: boolean, publicDemo: boolean): string {
  const key = esc(projectKey);
  const demo = sample && publicDemo;
  return `<section class="project" aria-labelledby="ws-title">
  <header class="project-head">
    ${demo ? `
    <div class="qr-line qr-links"><p class="project-platform">Takeover for Jira Cloud · Built on Forge</p>
    <p class="project-proof"><a href="./jira.html" target="_blank" rel="noopener" aria-describedby="pj-proof-note">See it in Jira</a><a href="./impact.html" target="_blank" rel="noopener" aria-describedby="pj-proof-note">See replay results</a><span class="visually-hidden" id="pj-proof-note">New tabs keep your decisions here.</span></p></div>
    <div class="project-cases">${qwenCaseView() || '<h1 id="ws-title" tabindex="-1">Which past routing decisions would this change break?</h1>'}</div>
    <div class="qr-guide"><h2>Try a routing rule in ShopFlow</h2>
    <p>Sample tickets · Six fictitious tickets, not a Jira site. Reload to reset.</p></div>` : `
    <h1 id="ws-title" tabindex="-1">${sample ? 'ShopFlow sample review' : `Routing review for ${key}`}</h1>
    <p class="project-promise">Which past routing decisions would this change break?</p>
    <p>Saved decisions can block a routing rule here or a recorded agent version in Kafka. No live agent or Jira Automation runs here.</p>
    ${sample ? `
    <p>Six fictitious tickets. The walkthrough below takes you from one decision to a rule your team can trust.</p>`
    : `<p>Confirm or correct a ticket’s component. Each choice becomes a shared test. When a pattern repeats, try a rule on past tickets before your team decides.</p>`}`}
  </header>
  <div data-region="loop"></div>
  <div class="project-grid" role="region" aria-labelledby="pj-h-lookup">
    <h2 class="project-section" id="pj-h-lookup">Look up any ticket</h2>
    <div class="project-col">
      <div data-region="ticket-form"></div>
      <div data-region="ticket"></div>
    </div>
    <div data-region="tests"></div>
  </div>
  ${demo ? kafkaCaseView() : ''}
</section>`;
}

/** Optional supervision loop drawn in its own region; it tells the page when shared tests change, and back. */
export type LoopMount = (region: HTMLElement, invoke: Invoke, projectKey: string, onChanged: (kind?: 'rules') => void, options?: { sample?: boolean }) => { refresh: () => void };

/**
 * `sample`: the ShopFlow walkthrough copy. `publicDemo`: the public website's framing (Jira Cloud app, links to the
 * Jira screenshots and the replay results). Both are on in the public demo build.
 */
export function mountProject(host: HTMLElement, invoke: Invoke, projectKey: string, loop?: LoopMount, options: { sample?: boolean; publicDemo?: boolean } = {}): void {
  const sample = options.sample ?? demoBuild;
  const publicDemo = options.publicDemo ?? demoBuild;
  mounts.get(host)?.abort();
  const controller = new AbortController();
  mounts.set(host, controller);
  const { signal } = controller;
  const project = projectKey.trim();
  if (!project) {
    host.innerHTML = offlineView();
    return;
  }

  const state: State = {
    links: '', tests: null, listLoading: true, listError: '',
    keyInput: '', keyError: '', keyInvalid: false,
    ticket: null, team: '', reason: '', fieldErrors: {}, advice: null, check: null,
    busy: null, busyKey: '', notice: '', actionError: '',
    existing: null, canManage: false, retireOpen: false, retireReason: '', retireError: '',
    admin: false, exported: { kind: 'closed' },
  };
  let listSeq = 0;
  let adviceSeq = 0;
  let exportSeq = 0;

  const draw = (name: string, html: string) => {
    const region = host.querySelector<HTMLElement>(`[data-region="${name}"]`);
    if (region) region.innerHTML = html;
  };
  const focus = (selector: string) => {
    const active = globalThis.document?.activeElement;
    const free = !active || active === globalThis.document.body || host.contains?.(active) !== false;
    if (free) host.querySelector<HTMLElement>(selector)?.focus();
  };

  // ── views ────────────────────────────────────────────────────────────────
  const keyFormView = () => {
    const lookup = state.busy === 'inspect';
    const message = state.keyError
      ? `<p class="project-error" id="pj-key-msg" role="alert">${esc(state.keyError)}</p>`
      : lookup ? `<p class="project-hint" id="pj-key-msg" role="status">Opening ${esc(state.busyKey)}…</p>` : '';
    return `<section class="project-card" aria-labelledby="pj-h-ticket"${lookup ? ' aria-busy="true"' : ''}>
  <h2 id="pj-h-ticket">Pick a ticket</h2>
  <form data-form="ticket" novalidate>
    <label for="pj-key">Ticket key</label>
    <div class="project-row">
      <input type="text" id="pj-key" name="ticket" value="${esc(state.keyInput)}" placeholder="${esc(project)}-12" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-describedby="pj-key-help${message ? ' pj-key-msg' : ''}"${state.keyInvalid ? ' aria-invalid="true"' : ''}>
      <button type="submit" class="btn btn-ink" id="pj-inspect"${lookup ? ' aria-disabled="true"' : ''}>Inspect</button>
    </div>
    <p class="project-hint" id="pj-key-help">Inspect a ${esc(project)} ticket to get a recommendation or save a test.</p>
    ${message}
  </form>
</section>`;
  };

  const ticketTitle = (t: Ticket) => t.at === null
    ? 'Current title'
    : `Title just before the change on ${day(t.at)}`;
  const ticketMove = (t: Ticket) => {
    if (t.from !== null && t.to !== null) return `Component moved from ${component(t.from)} to ${component(t.to)}.`;
    if (t.to !== null) return `Component set to ${component(t.to)}.`;
    if (t.from !== null) return `Component removed. It was ${component(t.from)}.`;
    return `${esc(t.key)} has not changed component in the available assignment history.`;
  };

  const ticketView = () => {
    if (state.busy === 'inspect') {
      return `<section class="project-card" aria-busy="true"><p class="project-hint" role="status">Opening ${esc(state.busyKey)}…</p></section>`;
    }
    const t = state.ticket;
    if (!t) return '';
    const working = state.busy !== null;
    const err = state.fieldErrors;
    const radios = t.teams.length
      ? t.teams.map((team, i) => `<label class="project-radio"><input type="radio" name="team" value="${esc(team)}"${state.team === team ? ' checked' : ''} id="pj-team-${i}"${err.team ? ' aria-invalid="true"' : ''}><span>${component(team)}</span></label>`).join('')
      : `<p class="project-hint">This project has no component to choose, so no test can be saved for ${esc(t.key)}.</p>`;
    const verdict = state.check && state.check.key === t.key
      ? `<p class="project-verdict is-${state.check.verdict}"><strong>${VERDICT_WORDS[state.check.verdict]}.</strong> ${verdictSentence(state.check)}</p>`
      : '';
    const locked = lockedMessage();
    const alert = state.actionError || err.team || err.reason;
    const status = alert
      ? `<div id="pj-msg" class="project-msg" tabindex="-1" role="alert"><p class="project-error">${esc(alert)}</p></div>`
      : `<div id="pj-msg" class="project-msg" tabindex="-1" role="status">${state.notice ? `<p class="project-notice">${esc(state.notice)}</p>` : ''}${verdict}</div>`;
    return `<section class="project-card" aria-labelledby="pj-ticket-title"${working ? ' aria-busy="true"' : ''}>
  <p class="project-key">${esc(t.key)}</p>
  <h2 id="pj-ticket-title" tabindex="-1">${esc(t.title)}</h2>
  <p class="project-when">${ticketTitle(t)}. ${ticketMove(t)}</p>
  ${state.links}
  <div class="project-advice">
    <button type="button" class="btn btn-card" data-act="suggest-ticket"${working ? ' aria-disabled="true"' : ''}>
      ${state.busy === 'suggest' ? 'Checking…' : 'Get recommendation'}
    </button>
    <p class="project-hint">Uses the saved test first, then checks the current title against active rules.</p>
    <div id="pj-advice" role="status" tabindex="-1">${state.advice ?
      `<p class="project-verdict is-${state.advice.tone}"><strong>${esc(state.advice.title)}</strong><br>${esc(state.advice.detail)}</p>` : ''}</div>
  </div>
  <form data-form="proposal" novalidate>
    <fieldset>
      <legend>Which component should own this ticket?</legend>
      <div class="project-radios">${radios}</div>
    </fieldset>
    <label for="pj-reason">Reason <span class="project-hint">(needed to save)</span></label>
    <textarea id="pj-reason" name="reason" rows="3" maxlength="${REASON_MAX}"${err.reason ? ' aria-invalid="true"' : ''}>${esc(state.reason)}</textarea>
    <p class="project-hint">${sample ? 'This sample test stays in this tab.' : 'Your test and reason are visible to everyone who can open this ticket.'} Checking a proposal saves nothing.</p>
    ${locked ? `<p class="project-hint project-locked" id="pj-locked">${esc(locked)}</p>` : ''}
    <div class="project-actions">
      <button type="button" class="btn btn-card" id="pj-check" data-act="check"${working ? ' aria-disabled="true"' : ''}>Test this proposal</button>
      <button type="submit" class="btn btn-ink" id="pj-save"${working || locked ? ' aria-disabled="true"' : ''}${locked ? ' aria-describedby="pj-locked"' : ''}>Save as shared test</button>
    </div>
    ${status}
  </form>
  ${retireView(t, working)}
</section>`;
  };

  /** Why this person cannot save over the ticket's test, or '' when they can. */
  const lockedMessage = () => state.existing && !state.canManage && state.ticket
    ? `${state.ticket.key} already has a shared test. Only a project administrator can replace or retire it.` : '';

  /** Administrators only: retiring a test asks for a reason first, in place. */
  const retireView = (t: Ticket, working: boolean) => {
    if (!state.existing || !state.canManage) return '';
    if (!state.retireOpen) return `<div class="project-retire"><button type="button" class="btn btn-card" data-act="retire-open"${working ? ' aria-disabled="true"' : ''}>Retire this test</button></div>`;
    return `<div class="project-retire is-open" role="group" aria-labelledby="pj-retire-q">
  <p id="pj-retire-q"><strong>Retire the shared test of ${esc(t.key)}?</strong> Checks and recommendations stop using it. Jira is not changed.</p>
  <label for="pj-retire-reason">Why it no longer applies <span class="project-hint">(kept with the record)</span></label>
  <textarea id="pj-retire-reason" name="retire-reason" rows="2" maxlength="${REASON_MAX}"${state.retireError && !state.retireReason.trim() ? ' aria-invalid="true"' : ''}>${esc(state.retireReason)}</textarea>
  ${state.retireError ? `<p class="project-error" id="pj-retire-msg" tabindex="-1" role="alert">${esc(state.retireError)}</p>` : ''}
  <div class="project-actions">
    <button type="button" class="btn btn-ink" data-act="retire-confirm"${working ? ' aria-disabled="true"' : ''}>${state.busy === 'retire' ? 'Retiring…' : 'Retire test'}</button>
    <button type="button" class="btn btn-card" data-act="retire-cancel">Keep it</button>
  </div>
</div>`;
  };

  const verdictSentence = (c: NonNullable<State['check']>) => {
    const who = `${component(c.team)} for ${esc(c.key)}`;
    if (c.origin) return `${who} · ${esc(c.origin)}.`;
    if (c.verdict === 'pass') return `${who} agrees with the shared tests.`;
    if (c.verdict === 'blocked') return `${who} contradicts a shared test.`;
    return `No shared test covers ${esc(c.key)} yet, so ${component(c.team)} cannot be checked.`;
  };

  const testsView = () => {
    const tests = state.tests ?? [];
    const lead = state.listLoading
      ? `<p class="project-hint" role="status">Loading shared tests…</p>`
      : state.listError ? `<p class="project-error" role="alert">${esc(state.listError)}</p>` : '';
    const body = state.tests === null || (!tests.length && state.listLoading)
      ? ''
      : tests.length
        ? `<ul class="project-tests">${tests.map((t) => `<li><button type="button" class="project-test" data-act="open" data-key="${esc(t.key)}"><span class="visually-hidden">Open test </span><span class="project-key">${esc(t.key)}</span><span class="project-test-team">${component(t.team)}</span><span class="project-test-reason">${esc(t.reason)}</span>${t.actor ? `<span class="project-test-by">${esc(t.actor)}</span>` : ''}<time class="project-test-at" datetime="${esc(t.at)}">${day(t.at)}</time></button></li>`).join('')}</ul>`
        : `<p>No shared tests yet. Inspect a ticket, choose its component and save the first one.</p>`;
    return `<section class="project-card" aria-labelledby="pj-h-tests"${state.listLoading ? ' aria-busy="true"' : ''}>
  <div class="project-listhead">
    <h2 id="pj-h-tests">Team tests</h2>
    <button type="button" class="btn btn-card" id="pj-refresh" data-act="refresh"${state.listLoading ? ' aria-disabled="true"' : ''}>Refresh</button>
  </div>
  ${lead}${body}${exportView()}
</section>`;
  };

  /** Administrators only, on request: a discreet button, then what the file holds and how CI uses it. */
  const exportView = () => {
    if (!state.admin) return '';
    const x = state.exported;
    const busy = x.kind === 'busy';
    const button = `<button type="button" class="btn btn-card" id="pj-export" data-act="export-tests"${busy ? ' aria-disabled="true"' : ''}>${busy ? 'Exporting…' : 'Export tests for CI'}</button>`;
    let panel = '';
    if (x.kind === 'failed') panel = `<p class="project-error" id="pj-export-msg" tabindex="-1" role="alert">No file was exported: ${esc(x.error)}</p>`;
    else if (x.kind === 'empty') panel = `<p id="pj-export-msg" tabindex="-1" role="status">No shared tests to export yet. Save one, then export again.</p>`;
    else if (x.kind === 'ready') panel = `<p id="pj-export-msg" tabindex="-1" role="status"><strong>${EXPORT_FILE} · ${x.count} ${x.count === 1 ? 'test' : 'tests'}.</strong> Only ticket keys and expected components: no titles, reasons or names. Takeover uploads nothing; you choose where the file goes.</p>
  <p>From your own agent, save its predictions for these tickets in active.json (version in use) and candidate.json (new version), then run:</p>
  <code class="project-export-cmd">${esc(CI_COMMAND)}</code>
  <details${x.started ? '' : ' open'}><summary>No file? Copy the JSON</summary>
    <label for="pj-export-json">Paste it into ${EXPORT_FILE}</label>
    <textarea id="pj-export-json" rows="6" readonly spellcheck="false">${esc(x.json)}</textarea>
  </details>`;
    const close = panel ? `<button type="button" class="btn btn-card" data-act="export-close">Close</button>` : '';
    return `<div class="project-export${panel ? ' is-open' : ''}">${button}${panel}${close}</div>`;
  };

  const drawKeyForm = () => draw('ticket-form', keyFormView());
  const drawTicket = () => draw('ticket', ticketView());
  const drawTests = () => draw('tests', testsView());

  // ── actions ──────────────────────────────────────────────────────────────
  /** Reload the list. The newest request wins, so a slow older reply cannot overwrite a newer one. */
  async function loadList(fromPerson = false): Promise<void> {
    const seq = ++listSeq;
    state.listLoading = true;
    state.listError = '';
    drawTests();
    if (fromPerson) focus('#pj-refresh');
    const reply = await call(invoke, { op: 'list' });
    if (signal.aborted || seq !== listSeq) return;
    const tests = reply.ok ? parseTests(reply.body.tests) : null;
    state.listLoading = false;
    if (tests) state.tests = tests;
    if (reply.ok) setAdmin(reply.body.canManage);
    if (!tests) {
      const why = reply.ok ? UNEXPECTED : reply.error;
      state.listError = `The list could not be ${state.tests ? 'refreshed' : 'loaded'}: ${why}`;
    }
    drawTests();
    if (fromPerson) focus('#pj-refresh');
  }

  async function inspect(raw: string): Promise<void> {
    if (state.busy) return;
    const key = raw.trim().toUpperCase();
    state.keyInput = key || raw;
    state.keyInvalid = !KEY_PATTERN.test(key);
    state.keyError = state.keyInvalid ? `Enter a ticket key such as ${project}-12.` : '';
    if (state.keyInvalid) {
      drawKeyForm();
      focus('#pj-key');
      return;
    }
    state.keyInput = key;
    state.busy = 'inspect';
    state.busyKey = key;
    drawKeyForm();
    drawTicket();
    focus('#pj-key');
    const reply = await call(invoke, { op: 'inspect', key });
    if (signal.aborted) return;
    state.busy = null;
    const ticket = reply.ok ? parseTicket(reply.body.ticket) : null;
    if (!ticket) {
      state.keyError = reply.ok ? UNEXPECTED : reply.error;
      state.keyInvalid = true;
      drawKeyForm();
      drawTicket();
      focus('#pj-key');
      return;
    }
    const manage = reply.ok ? reply.body.canManage : undefined;
    if (manage !== undefined && typeof manage !== 'boolean') {
      state.keyError = UNEXPECTED;
      state.keyInvalid = true;
      drawKeyForm();
      drawTicket();
      return focus('#pj-key');
    }
    if (setAdmin(manage)) drawTests();
    state.links = reply.ok ? currentLinks(reply.body.graph) : '';
    const latest = reply.ok ? parseTests(reply.body.tests) : null;
    const existing = (latest ?? state.tests)?.find((t) => t.key === ticket.key);
    const kept = existing && ticket.teams.includes(existing.team) ? existing : null;
    Object.assign(state, {
      ticket, team: kept?.team ?? '', reason: existing?.reason ?? '', keyInput: ticket.key, keyError: '', keyInvalid: false,
      fieldErrors: {}, advice: null, check: null, notice: '', actionError: '',
      // An older server has no governance: it let everyone replace a test, and it still decides.
      existing: existing ?? null, canManage: manage ?? true, retireOpen: false, retireReason: '', retireError: '',
    });
    drawKeyForm();
    drawTicket();
    focus('#pj-ticket-title');
  }

  /** What is missing before a save or a check; the first missing field gets the focus. */
  function missing(needReason: boolean): string | null {
    const errors: State['fieldErrors'] = {};
    if (!state.team) errors.team = 'Choose a component first.';
    if (needReason && !state.reason.trim()) errors.reason = 'Write the reason for this component. Your team will read it.';
    state.fieldErrors = errors;
    state.actionError = '';
    state.notice = '';
    if (!errors.team && !errors.reason) return null;
    drawTicket();
    return errors.team ? '#pj-team-0' : '#pj-reason';
  }

  async function save(): Promise<void> {
    const ticket = state.ticket;
    if (state.busy || !ticket) return;
    const locked = lockedMessage();
    if (locked) {
      state.actionError = locked;
      drawTicket();
      return focus('#pj-msg');
    }
    const invalid = missing(true);
    if (invalid) return focus(invalid);
    const { team } = state;
    state.busy = 'save';
    state.advice = null;
    state.check = null;
    drawTicket();
    focus('#pj-save');
    const reply = await call(invoke, { op: 'save', key: ticket.key, team, reason: state.reason.trim(), revision: ticket.revision });
    if (signal.aborted) return;
    state.busy = null;
    if (!reply.ok) {
      state.actionError = reply.error;
      drawTicket();
      return focus('#pj-msg');
    }
    const fresh = parseTicket(reply.body.ticket);
    if (fresh && fresh.key === ticket.key) state.ticket = fresh;
    state.existing = parseTests(reply.body.tests)?.find((t) => t.key === ticket.key) ?? { key: ticket.key, team, reason: state.reason.trim(), at: new Date().toISOString() };
    if (typeof reply.body.canManage === 'boolean') state.canManage = reply.body.canManage;
    if (setAdmin(reply.body.canManage)) drawTests();
    state.notice = `Saved. ${ticket.key} is now a shared test for ${teamName(team)}.`;
    drawTicket();
    focus('#pj-msg');
    linked?.refresh();
    await loadList();
  }

  async function suggestTicket(): Promise<void> {
    const ticket = state.ticket;
    if (state.busy || !ticket) return;
    const request = ++adviceSeq;
    state.busy = 'suggest';
    state.advice = state.check = null;
    state.actionError = state.notice = '';
    state.fieldErrors = {};
    drawTicket();
    focus('[data-act="suggest-ticket"]');
    const reply = await call(invoke, { op: 'suggest', key: ticket.key });
    if (signal.aborted || request !== adviceSeq) return;
    state.busy = null;
    const suggestion = reply.ok && parseSuggestion(reply.body);
    if (suggestion) state.advice = describeSuggestion(suggestion, ticket.key, ticket.teams);
    else state.actionError = reply.ok ? UNEXPECTED : reply.error;
    drawTicket();
    focus(state.advice ? '#pj-advice' : '#pj-msg');
  }

  async function check(): Promise<void> {
    const ticket = state.ticket;
    if (state.busy || !ticket) return;
    const invalid = missing(false);
    if (invalid) return focus(invalid);
    const { team } = state;
    const request = ++adviceSeq;
    state.busy = 'check';
    state.advice = state.check = null;
    drawTicket();
    focus('#pj-check');
    const reply = await call(invoke, { op: 'check', key: ticket.key, team });
    if (signal.aborted || request !== adviceSeq) return;
    state.busy = null;
    const verdict = reply.ok ? reply.body.verdict : null;
    if (reply.ok && (verdict === 'pass' || verdict === 'blocked' || verdict === 'untested')) {
      const explicit = reply.body.source !== undefined;
      const origin = explicit ? checkOrigin(reply.body) : '';
      const advice = explicit ? parseSuggestion(reply.body) : null;
      const consistent = advice?.source === 'rule'
        ? verdict === (team === advice.team ? 'pass' : 'blocked')
        : (advice?.source === 'conflict' || advice?.source === 'unavailable') && verdict === 'untested';
      if (explicit && !consistent) state.actionError = UNEXPECTED;
      else state.check = { key: ticket.key, team, verdict, origin };
    }
    else state.actionError = reply.ok ? 'The app sent no verdict for this proposal.' : reply.error;
    drawTicket();
    focus('#pj-msg');
  }

  async function retire(): Promise<void> {
    const ticket = state.ticket;
    if (state.busy || !ticket || !state.existing) return;
    const reason = state.retireReason.trim();
    if (!reason) {
      state.retireError = 'Write why this test no longer applies.';
      drawTicket();
      return focus('#pj-retire-reason');
    }
    state.busy = 'retire';
    state.retireError = '';
    drawTicket();
    const reply = await call(invoke, { op: 'retireTest', key: ticket.key, revision: ticket.revision, reason });
    if (signal.aborted) return;
    state.busy = null;
    if (!reply.ok) {
      state.retireError = `The test was not retired: ${reply.error}`;
      drawTicket();
      return focus('#pj-retire-msg');
    }
    linked?.refresh();
    void loadList();
    await inspect(ticket.key);
    if (signal.aborted || state.ticket?.key !== ticket.key) return;
    state.notice = `Retired. ${ticket.key} no longer has a shared test.`;
    drawTicket();
    focus('#pj-msg');
  }

  /** Opens the in-place confirmation, or closes it and gives the focus back to the button that opened it. */
  function toggleRetire(open: boolean) {
    state.retireOpen = open;
    state.retireError = '';
    if (!open) state.retireReason = '';
    drawTicket();
    focus(open ? '#pj-retire-reason' : '[data-act="retire-open"]');
  }

  /** Follows the server's word on the role; true when it changed. Losing the role drops any export on screen. */
  function setAdmin(manage: unknown): boolean {
    if (typeof manage !== 'boolean' || manage === state.admin) return false;
    state.admin = manage;
    if (!manage) closeExport();
    return true;
  }

  function closeExport() {
    exportSeq += 1;
    state.exported = { kind: 'closed' };
  }

  async function exportTests(): Promise<void> {
    if (!state.admin || state.exported.kind === 'busy') return;
    const seq = ++exportSeq;
    state.exported = { kind: 'busy' };
    drawTests();
    focus('#pj-export');
    const reply = await call(invoke, { op: 'exportTests' });
    if (signal.aborted || seq !== exportSeq) return;
    const data = reply.ok ? parseExport(reply.body.data, project) : null;
    if (!data) state.exported = { kind: 'failed', error: reply.ok ? UNEXPECTED : reply.error };
    else if (!data.tests.length) state.exported = { kind: 'empty' };
    else {
      const json = exportText(data);
      state.exported = { kind: 'ready', json, count: data.tests.length, started: downloadJson(EXPORT_FILE, json) };
    }
    drawTests();
    focus('#pj-export-msg');
  }

  // ── wiring ───────────────────────────────────────────────────────────────
  host.innerHTML = skeleton(project, sample, publicDemo);
  const replay = host.querySelector<HTMLElement>('.project-cases');
  if (replay) wireReplay(replay, signal);
  drawKeyForm();
  drawTests();
  const loopRegion = loop ? host.querySelector<HTMLElement>('[data-region="loop"]') : null;
  function onChanged(kind?: 'rules') {
    if (signal.aborted) return;
    if (kind !== 'rules') void loadList();
    const waiting = state.busy === 'check' || state.busy === 'suggest';
    if (!waiting && !state.check && !state.advice) return;
    adviceSeq += 1;
    if (waiting) state.busy = null;
    state.check = state.advice = null;
    state.notice = 'Routing changed. Check this ticket again for the latest answer.';
    drawTicket();
  }
  const linked = loop && loopRegion ? loop(loopRegion, invoke, project, onChanged, { sample }) : null;

  const target = (event: Event) => (event.target ?? null) as Target | null;
  host.addEventListener('click', (event) => {
    const el = target(event)?.closest?.('[data-act]');
    const act = el?.dataset?.act;
    if (act === 'refresh') { if (!state.listLoading) void loadList(true); }
    else if (act === 'open') void inspect(el?.dataset?.key ?? '');
    else if (act === 'suggest-ticket') void suggestTicket();
    else if (act === 'check') void check();
    else if (act === 'retire-open' && !state.busy) toggleRetire(true);
    else if (act === 'retire-cancel') toggleRetire(false);
    else if (act === 'retire-confirm') void retire();
    else if (act === 'export-tests') void exportTests();
    else if (act === 'export-close') { closeExport(); drawTests(); focus('#pj-export'); }
  }, { signal });
  host.addEventListener('submit', (event) => {
    const form = target(event)?.closest?.('form[data-form]')?.dataset?.form;
    if (!form) return;
    event.preventDefault();
    if (form === 'ticket') void inspect(state.keyInput);
    else if (form === 'proposal') void save();
  }, { signal });
  const sync = (event: Event) => {
    const t = target(event);
    const value = t?.value ?? '';
    if (t?.name === 'ticket') state.keyInput = value;
    else if (t?.name === 'team') state.team = value;
    else if (t?.name === 'reason') state.reason = value;
    else if (t?.name === 'retire-reason') state.retireReason = value;
  };
  host.addEventListener('input', sync, { signal });
  host.addEventListener('change', sync, { signal });

  void loadList();
}
