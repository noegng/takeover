// Supervision loop of one Jira project: the routing decisions people recorded in Jira, quick corrections saved as
// shared tests, the recurring pattern behind them, a rule written from a fixed template, its measure on the same
// historical titles, and the team's decision. Everything comes from the `project` resolver: no model, no Jira write.
// Approved rules become active for recommendations (ROUTING-V2.md): a title can be tried and a rule paused here.
// Regions are redrawn from state, so a late reply never wipes what the person is typing in another one.
// Governance (JURY-V2): the server says whether this person can manage (`canManage`); only then are approve, reject,
// pause and replacing a test offered. The server enforces it on every call; the page only avoids dead ends.
import { describeAlternative, parseAlternative, parseSupport, type Alternative } from './rule-alternative.ts';
import { checkOrigin, describeSuggestion, parseActiveRules, parseSuggestion, titleProblem, TITLE_MAX, type ActiveRule } from './routing-advice.ts';


type Payload = Record<string, unknown>;
type Invoke = (payload: Payload) => Promise<unknown>;
type Verdict = 'pass' | 'blocked' | 'untested';
type Outcome = 'fixes' | 'agrees' | 'breaks' | 'breaks-test';
type SharedTest = { key: string; team: string; reason: string; at: string; actor?: string };
type Decision = { key: string; title: string; at: string | null; jira: string | null; source: 'change' | 'creation' | 'none'; revision: string; test: SharedTest | null };
type Pattern = { from: string | null; to: string; tickets: string[]; terms: string[] };
type Rule = { term: string; team: string };
type Example = { key: string; title: string; jira: string | null; reference: string; source: 'test' | 'jira'; outcome: Outcome };
type Counts = Record<Outcome, number>;
type Report = { rule: Rule; text: string; measured: number; scanned: number; truncated: boolean; examples: Example[]; counts: Counts; unmeasuredTests: string[]; conflictingKeys: string[]; blockers: string[]; support: string[]; alternative: Alternative | null };
type RuleDecision = { choice: 'approve' | 'reject'; rule?: Rule; text: string; reason: string; at: string; counts: Counts; measured: number; actor?: string };
type Routing = { teams: string[]; scanned: number; limit: number; truncated: boolean; excluded: number; decisions: Decision[]; patterns: Pattern[]; history: RuleDecision[]; canManage: boolean };
type Action = 'approve' | 'reject' | 'pause' | 'retire' | 'save';
type Activity = { action: Action; actor: string; at: string; detail: string };
type Filter = 'todo' | 'corrected' | 'confirmed' | 'all';
type Target = { closest?: (selector: string) => Target | null; dataset?: Record<string, string | undefined>; name?: string; value?: string };

const REASON_MAX = 1000;
const OUTCOMES: Outcome[] = ['breaks-test', 'breaks', 'fixes', 'agrees'];
const OUTCOME_WORDS: Record<Outcome, string> = {
  'breaks-test': 'Contradicts a shared test',
  breaks: 'Changes Jira’s decision',
  fixes: 'Fixes',
  agrees: 'Already agrees',
};
const UNEXPECTED = 'The app sent a reply this page does not understand.';
const ACTION_WORDS: Record<Action, string> = { approve: 'Approved', reject: 'Rejected', pause: 'Paused', retire: 'Retired', save: 'Saved' };
/** The ShopFlow walkthrough (sample mode): the tickets and words of the six fictitious tickets. */
const SHOP = { confirm: 'SHOP-1', correct: ['SHOP-2', 'SHOP-3'], team: 'Payments', broad: 'retry', narrow: 'transaction', example: 'Transaction export fails' };

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const rec = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): v is string => typeof v === 'string';
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);
const team = (t: string | null) => (t === null ? 'no component' : esc(t));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** An optional author: absent on data saved before governance, a string otherwise. */
const optionalActor = (v: unknown): { actor?: string } | null => (v === undefined ? {} : str(v) ? { actor: v } : null);

function day(iso: string | null): string {
  if (iso === null) return 'date unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Day and UTC time: several decisions on one day stay distinct. */
function moment(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : `${day(iso)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC`;
}
/** The server's activity wording for a rule (`ruleDetail` in src/project.mjs). */
const ruleDetail = (r: Rule) => `"${r.term}" → ${r.team}`;
const reasonRequired = 'Write the reason. Your team will read it.';
const sameRule = (a: Rule | undefined, b: Rule) => a !== undefined && a.term === b.term && a.team === b.team;

// ── replies: parsed strictly, so a malformed answer never renders as data ──────────────────────────────────────
function parseTest(v: unknown): SharedTest | null {
  const r = rec(v);
  const by = optionalActor(r?.actor);
  return r && by && str(r.key) && str(r.team) && str(r.reason) && str(r.at) ? { key: r.key, team: r.team, reason: r.reason, at: r.at, ...by } : null;
}
/** `audit` of a routing reply: absent means none (older server), anything malformed means null (not shown). */
function parseAudit(v: unknown): Activity[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return null;
  const out: Activity[] = [];
  for (const item of v) {
    const r = rec(item);
    if (!r || !Object.hasOwn(ACTION_WORDS, r.action as string) || !str(r.actor) || !str(r.at) || !str(r.detail)) return null;
    out.push({ action: r.action as Action, actor: r.actor, at: r.at, detail: r.detail });
  }
  return out;
}
function parseCounts(v: unknown): Counts | null {
  const r = rec(v);
  return r && OUTCOMES.every((o) => Number.isInteger(r[o])) ? (r as Counts) : null;
}
function parseRouting(body: Record<string, unknown>): Routing | null {
  const { teams, scanned, limit, truncated, excluded, decisions, patterns, history } = body;
  // An older server has no governance: it let everyone manage, and it still decides.
  const canManage = body.canManage === undefined ? true : body.canManage;
  if (typeof canManage !== 'boolean') return null;
  if (!strs(teams) || !Number.isInteger(scanned) || !Number.isInteger(limit) || typeof truncated !== 'boolean' || !Number.isInteger(excluded)) return null;
  if (!Array.isArray(decisions) || !Array.isArray(patterns) || !Array.isArray(history)) return null;
  const ds: Decision[] = [];
  for (const v of decisions) {
    const r = rec(v);
    const test = r?.test === null ? null : parseTest(r?.test);
    if (!r || !str(r.key) || !str(r.title) || !str(r.revision) || !(r.at === null || str(r.at)) || !(r.jira === null || str(r.jira))) return null;
    if (!['change', 'creation', 'none'].includes(r.source as string) || (r.test !== null && test === null)) return null;
    ds.push({ key: r.key, title: r.title, at: r.at as string | null, jira: r.jira as string | null, source: r.source as Decision['source'], revision: r.revision, test });
  }
  const ps: Pattern[] = [];
  for (const v of patterns) {
    const r = rec(v);
    if (!r || !(r.from === null || str(r.from)) || !str(r.to) || !strs(r.tickets) || !strs(r.terms) || !r.terms.length) return null;
    ps.push({ from: r.from as string | null, to: r.to, tickets: r.tickets, terms: r.terms });
  }
  const hs: RuleDecision[] = [];
  for (const v of history) {
    const r = rec(v);
    const counts = parseCounts(r?.counts);
    const by = optionalActor(r?.actor);
    if (!r || !by || (r.choice !== 'approve' && r.choice !== 'reject') || !str(r.text) || !str(r.reason) || !str(r.at) || !counts || !Number.isInteger(r.measured)) return null;
    // `rule` names what was decided; an entry without a readable one simply gets no status.
    const rule = rec(r.rule);
    const decided = rule && str(rule.term) && str(rule.team) ? { rule: { term: rule.term, team: rule.team } } : {};
    hs.push({ choice: r.choice, ...decided, text: r.text, reason: r.reason, at: r.at, counts, measured: r.measured as number, ...by });
  }
  return { teams, scanned: scanned as number, limit: limit as number, truncated, excluded: excluded as number, decisions: ds, patterns: ps, history: hs, canManage };
}
function parseReport(v: unknown): Report | null {
  const r = rec(v);
  const rule = rec(r?.rule);
  const counts = parseCounts(r?.counts);
  if (!r || !rule || !str(rule.term) || !str(rule.team) || !str(r.text) || !counts || !Array.isArray(r.examples)) return null;
  if (![r.measured, r.scanned].every(Number.isInteger) || typeof r.truncated !== 'boolean' || !strs(r.unmeasuredTests) || !strs(r.blockers)) return null;
  const conflictingKeys = r.conflictingKeys === undefined ? [] : r.conflictingKeys;
  if (!strs(conflictingKeys)) return null;
  const examples: Example[] = [];
  for (const v of r.examples) {
    const e = rec(v);
    if (!e || !str(e.key) || !str(e.title) || !(e.jira === null || str(e.jira)) || !str(e.reference) || (e.source !== 'test' && e.source !== 'jira') || !OUTCOMES.includes(e.outcome as Outcome)) return null;
    examples.push({ key: e.key, title: e.title, jira: e.jira as string | null, reference: e.reference, source: e.source, outcome: e.outcome as Outcome });
  }
  const measuredRule = { term: rule.term, team: rule.team };
  // Optional additions (JURY-V3): anything malformed is dropped, never the verdict.
  const support = parseSupport(r.support);
  const alternative = support ? parseAlternative(r.alternative, measuredRule, support) : null;
  return { rule: measuredRule, text: r.text, measured: r.measured as number, scanned: r.scanned as number, truncated: r.truncated, examples, counts, conflictingKeys, unmeasuredTests: r.unmeasuredTests, blockers: r.blockers, support: support ?? [], alternative };
}

type Reply = { ok: true; body: Record<string, unknown> } | { ok: false; error: string };
async function call(invoke: Invoke, payload: Payload): Promise<Reply> {
  try {
    const r = rec(await invoke(payload));
    if (r?.ok === true) return { ok: true, body: r };
    if (r?.ok === false) return { ok: false, error: str(r.error) && r.error.trim() ? r.error : 'The request failed.' };
    return { ok: false, error: UNEXPECTED };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message ? error.message : 'The request failed. Try again.' };
  }
}

/** Status of one decision against the shared tests: the filter it belongs to. */
function statusOf(d: Decision): Exclude<Filter, 'all'> {
  if (!d.test) return 'todo';
  return d.test.team === d.jira ? 'confirmed' : 'corrected';
}

/**
 * Reasons offered for a save, best first: a rule sentence when a pattern to that team names a word of the title,
 * the team's earlier reasons (most recent first), then a plain sentence. Editable; nothing is saved without a click.
 */
export function quickReasons(data: Pick<Routing, 'patterns' | 'decisions'>, d: Decision, choice: string, limit = 3): string[] {
  const title = d.title.toLowerCase();
  const fromPattern = data.patterns
    .filter((p) => p.to === choice)
    .flatMap((p) => { const term = p.terms.find((t) => title.includes(t)); return term ? [`Titles about “${term}” belong to ${choice}.`] : []; });
  const earlier = data.decisions
    .flatMap((x) => (x.test && x.key !== d.key && x.test.team === choice ? [x.test] : []))
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((t) => t.reason.trim());
  const plain = choice === d.jira ? `Jira’s choice is right: ${choice} owns this work.` : `${choice} owns this work${d.jira ? `, not ${d.jira}` : ''}.`;
  const seen = new Set<string>();
  return [...fromPattern, ...earlier, plain].filter((r) => {
    const id = r.toLowerCase();
    if (!r || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, limit);
}

type CheckLine = { team: string; verdict: Verdict; origin: string };
type State = {
  data: Routing | null; loading: boolean; loadError: string; filter: Filter;
  open: Pick<Decision, 'key' | 'revision'> | null; choice: string; reason: string; saving: boolean; rowError: string;
  saved: { key: string; team: string; jira: string | null; checks: CheckLine[]; checkError: string } | null;
  term: string; ruleTeam: string; ruleSource: Pattern | null; measuring: boolean; measureError: string;
  report: Report | null; revision: string;
  decisionReason: string; deciding: boolean; decisionError: string; decisionNotice: string; approved: Rule | null;
  /** null: the server sent rules this page does not understand. */
  activeRules: ActiveRule[] | null;
  routeTitle: string; suggesting: boolean; suggested: boolean;
  confirmPause: string | null; pausing: boolean; pauseError: string; paused: ActiveRule | null;
  /** null: the server sent an activity list this page does not understand. */
  audit: Activity[] | null;
  /** Walkthrough progress that the server does not keep: terms measured and a new title the approved rule sent to Payments. */
  measured: Set<string>; paymentsSeen: boolean;
  /** Recent activity unfolded by the person: kept across redraws. */
  activityOpen: boolean;
};

const demoBuild = import.meta.env?.MODE === 'demo';

/**
 * The last page state per connection. Leaving the page and coming back on the same connection (the sample's tab
 * memory) finds what the server does not keep: the terms measured, the title that reached Payments and the rule
 * draft. A new connection (a reset sample, a reload) starts fresh. Nothing here is written anywhere.
 */
const lastStates = new WeakMap<Invoke, State>();

/** `sample`: ShopFlow copy and ticket order (always on in the public demo build). */
export function mountLoop(region: HTMLElement, invoke: Invoke, projectKey: string, onChanged: (kind?: 'rules') => void = () => {}, options: { sample?: boolean } = {}): { refresh: () => void } {
  const demo = options.sample ?? demoBuild;
  const project = esc(projectKey);
  const last = demo ? lastStates.get(invoke) : undefined;
  const state: State = {
    data: null, loading: true, loadError: '', filter: 'todo',
    open: null, choice: '', reason: '', saving: false, rowError: '', saved: null,
    term: last?.term ?? '', ruleTeam: last?.ruleTeam ?? '', ruleSource: last?.ruleSource ?? null, measuring: false, measureError: '', report: null, revision: '',
    decisionReason: '', deciding: false, decisionError: '', decisionNotice: '', approved: null,
    activeRules: [], routeTitle: '', suggesting: false, suggested: false,
    confirmPause: null, pausing: false, pauseError: '', paused: null,
    audit: [], measured: last?.measured ?? new Set(), paymentsSeen: last?.paymentsSeen ?? false, activityOpen: false,
  };
  if (demo) lastStates.set(invoke, state);
  let loadSeq = 0;
  let measureSeq = 0;
  let suggestSeq = 0;

  region.innerHTML = `<section class="loop" aria-labelledby="lp-h">
  <div data-loop="guide"></div>
  <div data-loop="head"></div>
  <div class="loop-grid"><div data-loop="list"></div><div class="loop-side"><div data-loop="rule"></div>
    <section class="project-card loop-route" aria-labelledby="lp-h-route">
      <h2 id="lp-h-route">Where would a new ticket go?</h2>
      <p class="project-hint">Try a title against active rules. The title is never saved. For an existing ticket, inspect its key below to include its shared test.</p>
      <form data-form="route-try" class="route-try" novalidate>
        <label for="route-title">Ticket title</label>
        <div class="route-try-row">
          <input type="text" id="route-title" name="route-title" maxlength="${TITLE_MAX}" autocomplete="off" placeholder="e.g. Transaction export fails" aria-describedby="route-result">
          <button type="submit" class="btn btn-ink" data-act="route-suggest">Suggest a component</button>
        </div>
      </form>
      <div id="route-result" class="route-result" role="status" aria-live="polite"><div data-loop="result"></div></div>
      <div data-loop="active"></div>
    </section>
  </div></div>
</section>`;
  const draw = (name: string, html: string) => {
    const el = region.querySelector<HTMLElement>(`[data-loop="${name}"]`);
    if (el) el.innerHTML = html;
  };
  const focus = (selector: string) => region.querySelector<HTMLElement>(selector)?.focus();

  // ── views ────────────────────────────────────────────────────────────────────────────────────────────────────
  const headView = () => {
    const d = state.data;
    const counts = { todo: 0, corrected: 0, confirmed: 0, all: d?.decisions.length ?? 0 };
    for (const x of d?.decisions ?? []) counts[statusOf(x)] += 1;
    const filters: [Filter, string][] = [['todo', 'To review'], ['corrected', 'Corrected'], ['confirmed', 'Confirmed'], ['all', 'All']];
    const scope = d && !demo
      ? `<p class="loop-scope">${plural(d.decisions.length, 'decision')} read from Jira with your permissions: up to ${d.limit} recently updated ${project} tickets with a component${d.truncated ? ', limited to the newest matches' : ''}, plus tickets that already have a shared test. ${d.excluded ? `${plural(d.excluded, 'ticket')} with several components at creation ${d.excluded === 1 ? 'is' : 'are'} left out. ` : ''}Titles are shown as Jira knew them when the component was chosen.</p>`
      : '';
    return `<header class="loop-head">
  <div class="loop-bar">
    <div class="loop-filters" role="group" aria-label="Show decisions">${filters.map(([id, label]) => `<button type="button" class="loop-filter" data-act="loop-filter" data-filter="${id}" aria-pressed="${state.filter === id}"><span class="loop-filter-label">${label}</span> <span class="loop-filter-n">${counts[id]}</span></button>`).join('')}</div>
    <button type="button" class="btn btn-card" id="lp-refresh" data-act="loop-refresh"${state.loading ? ' aria-disabled="true"' : ''}>Refresh</button>
  </div>
  ${state.loading ? '<p class="project-hint" role="status">Reading decisions from Jira…</p>' : ''}
  ${state.loadError ? `<p class="project-error" role="alert">${esc(state.loadError)}</p>` : ''}
  <div class="loop-intro">
    <h2 id="lp-h" tabindex="-1">${demo ? 'Sample routing decisions' : 'Routing decisions recorded in Jira'}</h2>
    ${demo ? '<p>Shared tests are simulated here. Nothing connects to Jira or Rovo. Choose a reason and save each decision to test your rule.</p>'
      : `<p>Each component below is the last one recorded in Jira for the ticket, by a person or an automation rule (the author is not read). Confirm or correct it: your answer becomes a shared test that the existing check and the Rovo action consult. No model runs on this page and nothing is written to Jira.</p>`}
    ${scope}
    ${d && !d.canManage ? '<p class="loop-role">You can save a shared test on a ticket that has none and measure rules. A project administrator approves, pauses or replaces them.</p>' : ''}
  </div>
</header>`;
  };

  const formView = (d: Decision, teams: string[]) => {
    const data = state.data!;
    const reasons = state.choice ? quickReasons(data, d, state.choice) : [];
    return `<form class="loop-form" data-form="loop-save" novalidate aria-label="Shared test for ${esc(d.key)}">
  <fieldset><legend>Which component should own ${esc(d.key)}?</legend>
    <div class="project-radios">${teams.map((t, i) => `<label class="project-radio"><input type="radio" name="loop-team" id="lp-team-${i}" value="${esc(t)}"${state.choice === t ? ' checked' : ''}><span>${esc(t)}${t === d.jira ? ' <small>(Jira)</small>' : ''}</span></label>`).join('')}</div>
  </fieldset>
  ${reasons.length ? `<div class="loop-chips" role="group" aria-label="Quick reasons">${reasons.map((r) => `<button type="button" class="loop-chip" data-act="loop-reason" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div>` : ''}
  <label for="lp-reason">Reason <span class="project-hint">(your team reads it)</span></label>
  <textarea id="lp-reason" name="loop-reason" rows="2" maxlength="${REASON_MAX}"${state.rowError === reasonRequired ? ' aria-invalid="true" aria-describedby="lp-row-msg"' : ''}>${esc(state.reason)}</textarea>
  <div class="project-actions">
    <button type="submit" class="btn btn-ink" id="lp-save"${state.saving ? ' aria-disabled="true"' : ''}>${state.saving ? 'Saving…' : 'Save as shared test'}</button>
    <button type="button" class="btn btn-card" data-act="loop-cancel">Cancel</button>
  </div>
  ${state.rowError ? `<p class="project-error" id="lp-row-msg" tabindex="-1" role="alert">${esc(state.rowError)}</p>` : ''}
</form>`;
  };

  /** Shown above the list: the saved ticket may have just left the current filter. */
  const checkView = () => {
    const s = state.saved;
    if (!s) return '';
    const words: Record<Verdict, string> = { pass: 'Pass', blocked: 'Blocked', untested: 'Untested' };
    // A blocked line right after a save is the old destination being refused, not a failed save: say so.
    const why = (c: CheckLine) => (c.verdict === 'blocked' && c.team === s.jira && c.team !== s.team ? ' · Jira’s earlier choice, now refused by this test' : '');
    const lines = s.checks.map((c) => `<li class="is-${c.verdict}"><strong>${words[c.verdict]}</strong> · ${esc(c.team)} for ${esc(s.key)}${why(c)}</li>`).join('');
    const origins = [...new Set(s.checks.map((c) => c.origin))];
    const origin = !s.checks.length ? ''
      : origins.length === 1 && origins[0] === 'by shared test'
        ? `<p class="loop-origin">${s.checks.length === 1 ? 'This verdict comes' : 'Both verdicts come'} from the shared test just saved: shared tests come before approved rules.</p>`
        : `<p class="loop-origin">${s.checks.map((c) => `${esc(c.team)}: ${esc(c.origin)}.`).join(' ')}</p>`;
    return `<div class="loop-check is-saved" id="lp-check" tabindex="-1" role="status">
  <p class="loop-saved"><strong>Saved.</strong> ${esc(s.key)} now belongs to ${esc(s.team)} in your shared tests.</p>
  <p>${demo ? 'Demo check results' : 'The existing check, used by “Test this proposal” and the Rovo action, now answers'}:</p>
  ${lines ? `<ul>${lines}</ul>` : ''}${origin}${s.checkError ? `<p class="project-error">${esc(s.checkError)}</p>` : ''}
  ${nextButton()}
</div>`;
  };

  const listView = () => {
    const d = state.data;
    if (!d) return '';
    const rows = d.decisions.filter((x) => state.filter === 'all' || statusOf(x) === state.filter);
    // Follow the guided demo in ticket order. Jira keeps its most recently updated tickets first.
    if (demo) rows.sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
    const empty = d.decisions.length === 0
      ? `<p>No ticket of ${project} has a component yet, so there is no routing decision to review. Set a component on a ticket in Jira, then refresh.</p>`
      : `<p>No decision in this view.</p>`;
    const items = rows.map((x) => {
      const status = statusOf(x);
      const when = x.source === 'creation' ? `set at creation, ${day(x.at)}` : x.source === 'none' ? 'no component in Jira' : `set ${day(x.at)}`;
      const verdict = x.test
        ? `<p class="loop-test is-${status}"><strong>${status === 'confirmed' ? 'Confirmed' : `Corrected to ${esc(x.test.team)}`}</strong> · ${esc(x.test.reason)}${x.test.actor ? ` <span class="loop-by">· ${esc(x.test.actor)}</span>` : ''}</p>`
        : '';
      const open = state.open?.key === x.key;
      // Replacing a saved test is an administrator's call; anyone may save the first one.
      const editable = d.canManage || !x.test;
      return `<li class="loop-row${open ? ' is-open' : ''}" data-key="${esc(x.key)}">
  <p class="project-key">${esc(x.key)}</p>
  <p class="loop-title">${esc(x.title)}</p>
  <p class="loop-meta">Jira: <strong>${team(x.jira)}</strong> · ${when}</p>
  ${verdict}
  ${open ? formView(x, d.teams) : !editable ? '' : `<div class="loop-actions">
    ${x.jira && x.test?.team !== x.jira ? `<button type="button" class="btn btn-card" data-act="loop-keep" data-key="${esc(x.key)}" aria-label="Jira is right for ${esc(x.key)}">Jira is right</button>` : ''}
    <button type="button" class="btn btn-card" data-act="loop-correct" data-key="${esc(x.key)}" aria-label="${x.test ? 'Change' : 'Correct'} ${esc(x.key)}">${x.test ? 'Change' : 'Correct'}</button>
  </div>`}
</li>`;
    }).join('');
    return `<section class="loop-list" aria-label="Decisions">${checkView()}${rows.length ? `<ol>${items}</ol>` : `<div class="loop-empty">${empty}</div>`}</section>`;
  };

  const reportView = (r: Report) => {
    const c = r.counts;
    const mentioned = r.examples.length;
    const rows = r.examples.map((e) => `<tr class="is-${e.outcome}">
  <th scope="row"><span class="project-key">${esc(e.key)}</span><span class="loop-title">${esc(e.title)}</span></th>
  <td data-label="Jira">${team(e.jira)}</td>
  <td data-label="Reference">${esc(e.reference)} <small>${e.source === 'test' ? 'shared test' : 'Jira'}</small></td>
  <td data-label="With the rule"><strong>${OUTCOME_WORDS[e.outcome]}</strong></td>
</tr>`).join('');
    const blocked = r.blockers.length > 0;
    const needsReason = c.breaks > 0;
    const manage = state.data?.canManage ?? false;
    const replaced = state.activeRules?.find((a) => a.term === r.rule.term);
    const replacement = !replaced ? ''
      : replaced.team === r.rule.team ? ` The same rule is already active: approving records this decision and keeps it active.`
        : ` It replaces the active rule “${esc(replaced.term)}” → ${esc(replaced.team)}: those titles will no longer be recommended to ${esc(replaced.team)}.`;
    const warning = r.conflictingKeys.length
      ? ` <strong>Rules would disagree on ${r.conflictingKeys.map(esc).join(', ')}.</strong> A person must choose the component for titles that match both rules.`
      : '';
    const effect = blocked ? '' : `<p class="loop-effect" id="lp-effect"><strong>${manage ? 'If you approve' : 'If an administrator approves'}:</strong> new tickets whose title mentions “${esc(r.rule.term)}” are recommended to ${esc(r.rule.team)} in ${project}. Shared tests still come first. Nothing is written to Jira.${replacement}${warning}</p>`;
    // The decision the rule would break, named: the reason a person blocks it.
    const protectedViews = r.examples.filter((e) => e.outcome === 'breaks-test')
      .map((e) => `<p class="loop-protected">It would send ${esc(e.key)} “${esc(e.title)}” to ${esc(r.rule.team)}, but your shared test keeps it with ${esc(e.reference)}.</p>`).join('');
    const contradicts = c['breaks-test'] ? `contradicts ${plural(c['breaks-test'], 'shared test')}` : 'contradicts no shared test';
    // The verdict leads the report, so it is on screen as soon as the measure lands, whatever the window height.
    const verdict = blocked
      ? `<div class="loop-blockers" id="lp-verdict" tabindex="-1" role="note"><strong>Approval is blocked.</strong><ul>${r.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>${protectedViews}</div>`
      : `<div class="loop-ready" id="lp-verdict" tabindex="-1"><strong>Ready for a decision.</strong> It fixes ${c.fixes} and ${contradicts}.${needsReason ? ` It changes ${plural(c.breaks, 'decision')} recorded in Jira, so approving needs a reason.` : ''}</div>`;
    const decision = !manage
      ? `${effect}<p class="loop-role">Only a project administrator can approve or reject this rule. Share this measure with one.</p>`
      : `<form data-form="loop-decide" novalidate class="loop-decide">
    <label for="lp-decision-reason">Reason${needsReason && !blocked ? ' <span class="project-hint">(needed to approve: it changes Jira decisions)</span>' : ' <span class="project-hint">(optional)</span>'}</label>
    <textarea id="lp-decision-reason" name="loop-decision-reason" rows="2" maxlength="${REASON_MAX}">${esc(state.decisionReason)}</textarea>
    ${effect}
    <p class="project-hint">Everyone with project access can read this rule, its results and your reason. Leave out restricted details. A rejection only declines this proposal: it never pauses an active rule.</p>
    <div class="project-actions">
      <button type="button" class="btn btn-ink" id="lp-approve" data-act="loop-decide" data-choice="approve"${blocked || state.deciding ? ' aria-disabled="true"' : ''}${blocked ? ' aria-describedby="lp-verdict"' : ' aria-describedby="lp-effect"'}>Approve rule</button>
      <button type="button" class="btn btn-card" id="lp-reject" data-act="loop-decide" data-choice="reject"${state.deciding ? ' aria-disabled="true"' : ''}>Reject rule</button>
    </div>
    ${state.decisionError ? `<p class="project-error" id="lp-decision-msg" tabindex="-1" role="alert">${esc(state.decisionError)}</p>` : ''}
  </form>`;
    return `<div class="loop-report" id="lp-report" tabindex="-1">
  ${verdict}
  ${alternativeView(r)}
  <p class="loop-provenance">Deterministic simulation · the rule’s words applied to ${plural(r.measured, 'title')} as Jira knew them. Not an agent’s answer: no model ran.</p>
  <p class="loop-sum">The rule mentions <strong>${mentioned} of ${r.measured}</strong> decisions. It fixes <strong>${c.fixes}</strong>, already agrees with <strong>${c.agrees}</strong>, changes <strong>${c.breaks}</strong> decision${c.breaks === 1 ? '' : 's'} recorded in Jira and contradicts <strong>${c['breaks-test']}</strong> shared test${c['breaks-test'] === 1 ? '' : 's'}. The ${r.measured - mentioned} other decisions do not mention “${esc(r.rule.term)}” and are not measured.</p>
  ${supportView(r)}
  ${mentioned ? `<div class="loop-table"><table><caption class="visually-hidden">Decisions the rule mentions</caption><thead><tr><th scope="col">Ticket</th><th scope="col">Jira</th><th scope="col">Reference</th><th scope="col">With the rule (${esc(r.rule.team)})</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
  ${r.truncated ? `<p class="project-hint">The search covered the ${r.scanned} most recently updated tickets. Older tickets may also appear if they have shared tests.</p>` : ''}
  ${decision}
</div>`;
  };
  /** The corrections the rule agrees with, kept apart from the other tickets it mentions. */
  const supportView = (r: Report) => {
    if (!r.support.length) return '';
    const others = r.examples.filter((e) => !r.support.includes(e.key)).map((e) => e.key);
    return `<p class="loop-support">Corrections behind this rule: ${r.support.map(esc).join(', ')}. ${others.length ? `Other tickets matching “${esc(r.rule.term)}”: ${others.map(esc).join(', ')}.` : 'It mentions no other ticket.'}</p>`;
  };
  /** A safer wording found by the server; measuring it is a new measure, and approving it still needs a decision. */
  const alternativeView = (r: Report) => {
    const a = r.alternative;
    if (!a) return '';
    const words = describeAlternative(a, r.support);
    return `<div class="loop-alternative" id="lp-alternative">
  <p><strong>Safer option:</strong> ${esc(words.lead)}</p>
  <p>${esc(words.outside)}</p>
  <p class="project-hint">${esc(words.caution)}</p>
  <button type="button" class="btn btn-card" data-act="loop-alternative"${state.measuring ? ' aria-disabled="true"' : ''}>Measure “${esc(a.rule.term)}”</button>
</div>`;
  };
  /**
   * Where an approval stands now, only from what the server sent: the active rule it created, a later approval of
   * the same words, or a pause recorded in the activity after it. Without such evidence: “Not active now”.
   */
  const approvalStatus = (h: RuleDecision, history: RuleDecision[]): string => {
    const rule = h.rule;
    if (h.choice !== 'approve' || !rule || state.activeRules === null) return '';
    if (state.activeRules.some((a) => sameRule(a, rule) && a.at === h.at)) return 'Active now';
    const next = history.filter((x) => x.choice === 'approve' && x.rule?.term === rule.term && x.at > h.at).map((x) => x.at).sort()[0];
    const pause = (state.audit ?? []).filter((a) => a.action === 'pause' && a.detail === ruleDetail(rule) && a.at > h.at && (next === undefined || a.at < next))
      .map((a) => a.at).sort()[0];
    if (pause) return `Paused <time datetime="${esc(pause)}">${moment(pause)}</time>`;
    return next ? 'Replaced by a later approval' : 'Not active now';
  };
  const historyView = (history: RuleDecision[]) => history.length ? `<section class="loop-history" aria-labelledby="lp-h-history">
  <h3 id="lp-h-history">Rule decisions in ${project}</h3>
  <ol>${history.map((h) => { const status = approvalStatus(h, history); return `<li><strong>${h.choice === 'approve' ? 'Approved' : 'Rejected'}</strong> · <time datetime="${esc(h.at)}">${day(h.at)}</time>${h.actor ? ` · by ${esc(h.actor)}` : ''}${status ? ` · <span class="loop-status">${status}</span>` : ''}<br>${esc(h.text)}<br><span class="project-hint">Measured on ${h.measured}: fixes ${h.counts.fixes}, agrees ${h.counts.agrees}, changes ${h.counts.breaks} Jira decision${h.counts.breaks === 1 ? '' : 's'}, contradicts ${h.counts['breaks-test']} shared test${h.counts['breaks-test'] === 1 ? '' : 's'}.${h.reason ? ` Reason: ${esc(h.reason)}` : ''}</span></li>`; }).join('')}</ol>
</section>` : '';

  /** Recent governed changes, folded by default: who did what, never a ticket's private detail. */
  const activityView = () => {
    const items = state.audit ?? [];
    return items.length ? `<details class="loop-activity"${state.activityOpen ? ' open' : ''}><summary>Recent activity <span class="route-count">${items.length}</span></summary>
  <ol>${items.map((a) => `<li><strong>${ACTION_WORDS[a.action]}</strong> ${esc(a.detail)} · ${esc(a.actor)} · <time datetime="${esc(a.at)}">${moment(a.at)}</time></li>`).join('')}</ol>
</details>` : '';
  };

  // ── ShopFlow walkthrough (sample mode only): progress from the data, one button to the next control ──────────
  type Step = { label: string; action: string; done: boolean; go: (run: boolean) => void };
  const testOf = (key: string) => state.data?.decisions.find((x) => x.key === key)?.test ?? null;
  const decided = (term: string) => state.data?.history.some((h) => h.text.includes(`“${term}”`)) ?? false;
  /** Shows a row whatever the filter and opens its form, as its own button would, `pick` already chosen. Never saves. */
  const reveal = (key: string, keep: boolean, pick?: string) => {
    const x = state.data?.decisions.find((d) => d.key === key);
    if (x && state.filter !== 'all' && statusOf(x) !== state.filter) { state.filter = 'all'; drawHead(); }
    openRow(key, keep, pick);
  };
  const setRule = (term: string, run: boolean) => {
    if (state.measuring || state.deciding) return;
    state.term = term;
    state.ruleTeam = SHOP.team;
    clearReport();
    state.decisionNotice = '';
    if (run) return void measure();
    drawRule();
    focus('#lp-measure');
  };
  const steps = (): Step[] => {
    const confirmed = testOf(SHOP.confirm);
    const toFix = SHOP.correct.filter((k) => testOf(k)?.team !== SHOP.team);
    const ready = state.report?.rule.term === SHOP.narrow && state.report.rule.team === SHOP.team && !state.report.blockers.length;
    // The guide leads to the decision and never takes it: the reason when the measure requires one, otherwise the button.
    const decision = state.report?.counts.breaks ? '#lp-decision-reason' : '#lp-approve';
    // A paused rule keeps its approval in the history: only the active list says it routes titles now.
    const active = state.activeRules?.some((r) => r.term === SHOP.narrow && r.team === SHOP.team) ?? false;
    return [
      { label: `Confirm ${SHOP.confirm}`, action: `confirm ${SHOP.confirm}`, done: !!confirmed && confirmed.team === state.data?.decisions.find((x) => x.key === SHOP.confirm)?.jira, go: () => reveal(SHOP.confirm, true) },
      { label: `Correct ${SHOP.correct.join(' and ')} to ${SHOP.team}`, action: `correct ${toFix[0] ?? SHOP.correct[0]}`, done: !toFix.length, go: () => reveal(toFix[0] ?? SHOP.correct[0]!, false, SHOP.team) },
      { label: `Measure “${SHOP.broad}” → ${SHOP.team}`, action: `measure “${SHOP.broad}”`, done: state.measured.has(SHOP.broad) || decided(SHOP.broad), go: (run) => setRule(SHOP.broad, run) },
      { label: `Measure “${SHOP.narrow}” and approve it`, action: ready ? `approve “${SHOP.narrow}”` : `measure “${SHOP.narrow}”`, done: active, go: (run) => (ready ? focus(decision) : setRule(SHOP.narrow, run)) },
      { label: 'Try a new title', action: 'try a new title', done: state.paymentsSeen, go: () => { offerExample(); focus('#route-title'); } },
    ];
  };
  /** Fills the title field with an example, only when the person has not typed one. Never submits. */
  const offerExample = () => {
    if (state.routeTitle.trim()) return;
    state.routeTitle = SHOP.example;
    const input = region.querySelector<HTMLInputElement>('#route-title');
    if (input) input.value = SHOP.example;
  };
  const nextStep = () => (state.data ? steps().find((x) => !x.done) ?? null : null);
  const nextButton = () => {
    const next = demo ? nextStep() : null;
    return next ? `<button type="button" class="btn btn-card" data-act="guide-next" data-run="measure">Next: ${esc(next.action)}</button>` : '';
  };
  const guideView = () => {
    if (!demo || !state.data) return '';
    const all = steps();
    const current = all.find((x) => !x.done);
    const at = current ? all.indexOf(current) + 1 : all.length;
    return `<nav class="loop-guide" aria-label="ShopFlow walkthrough">
  <p class="loop-guide-head">${current ? `Walkthrough · step ${at} of ${all.length}` : 'Walkthrough done. Inspect SHOP-4 below, or pause the rule and ask again.'}</p>
  <ol>${all.map((x, i) => x === current
    ? `<li class="loop-guide-step is-current" aria-current="step"><span class="loop-guide-n">${i + 1}</span> <span class="loop-guide-label">${x.label}</span> <button type="button" class="btn btn-ink loop-guide-go" data-act="guide-next">Show me</button></li>`
    : `<li class="loop-guide-step${x.done ? ' is-done' : ''}"><span class="loop-guide-n">${i + 1}</span> <span class="loop-guide-label">${x.label}</span>${x.done ? ' <span class="visually-hidden">(done)</span>' : ''}</li>`).join('')}</ol>
  ${state.report && !state.saved && at === 4 ? `<div id="lp-check">${nextButton()}</div>` : ''}
</nav>`;
  };

  /** The team's last word on this exact rule, when it was a rejection. */
  const rejection = (rule: Rule) => {
    const latest = state.data?.history.find((h) => sameRule(h.rule, rule));
    return latest?.choice === 'reject' ? latest : null;
  };
  const previewView = () => {
    const d = state.data;
    if (!d) return '';
    const draft = { term: state.term.trim().toLowerCase(), team: state.ruleTeam };
    const rejected = draft.term && draft.team ? rejection(draft) : null;
    const p = state.ruleSource;
    const lead = p
      ? `<p>Shared tests for ${p.tickets.map(esc).join(', ')} specify ${esc(p.to)} instead of ${team(p.from)}. Their titles share “${esc(p.terms.find((t) => t === state.term.trim().toLowerCase()) ?? p.terms[0]!)}”.</p>`
      : d.patterns.length === 0
        ? `<p>No recurring pattern yet. When two corrections move tickets from the same component to the same new one and their titles share a word, a rule is proposed here. You can also write one and measure it now.</p>`
        : '';
    const alternatives = d.patterns.filter(x => x !== p);
    const others = alternatives.length > 0
      ? `<p class="project-hint">${plural(alternatives.length, 'other pattern')}: ${alternatives.map((x, i) => `<button type="button" class="loop-link" data-act="loop-pattern" data-index="${d.patterns.indexOf(x)}">${team(x.from)} → ${esc(x.to)}</button>${i < alternatives.length - 1 ? ', ' : ''}`).join('')}</p>`
      : '';
    return `${lead}${others}
  <blockquote class="loop-rule-text" aria-live="polite">${esc(rulePreview())}</blockquote>
  <p class="project-hint">${p ? 'Written from these corrections with a fixed template. No model wrote it.' : 'Written by you. No model wrote it.'}</p>
  ${rejected ? `<p class="project-hint loop-rejected">“${esc(draft.term)}” → ${esc(draft.team)} was rejected on <time datetime="${esc(rejected.at)}">${day(rejected.at)}</time>. You can still measure it again. The reason is in the rule decisions below.</p>` : ''}`;
  };
  const ruleView = () => {
    const d = state.data;
    if (!d) return '';
    const p = state.ruleSource;
    return `<section class="project-card loop-rule" aria-labelledby="lp-h-rule"${state.measuring ? ' aria-busy="true"' : ''}>
  <h2 id="lp-h-rule" tabindex="-1">Proposed rule</h2>
  <div data-loop="preview">${previewView()}</div>
  <form data-form="loop-rule" novalidate>
    <label for="lp-term">Title word or pair</label>
    <input type="text" id="lp-term" name="loop-term" value="${esc(state.term)}" autocomplete="off" spellcheck="false">
    ${p ? `<div class="loop-chips" role="group" aria-label="Words the corrected titles share">${p.terms.map((t) => `<button type="button" class="loop-chip" data-act="loop-term" data-term="${esc(t)}" aria-pressed="${state.term.trim() === t}">${esc(t)}</button>`).join('')}</div>` : ''}
    <fieldset class="loop-choices"><legend>Component</legend>
      <div class="loop-choice-row">${d.teams.map((t, i) => `<label class="loop-choice"><input type="radio" name="loop-rule-team" id="lp-rule-team-${i}" value="${esc(t)}"${state.ruleTeam === t ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div>
    </fieldset>
    <div class="project-actions"><button type="submit" class="btn btn-ink" id="lp-measure"${state.measuring ? ' aria-disabled="true"' : ''}>${state.measuring ? 'Measuring…' : 'Measure on past decisions'}</button></div>
    ${state.measureError ? `<p class="project-error" id="lp-measure-msg" tabindex="-1" role="alert">${esc(state.measureError)}</p>` : ''}
  </form>
  ${state.report ? reportView(state.report) : ''}
  ${state.decisionNotice ? `<div class="project-notice loop-done" id="lp-decision-done" tabindex="-1" role="status"><p>${esc(state.decisionNotice)}</p>${state.approved ? `<button type="button" class="btn btn-card" data-act="route-try">Try a new title</button>` : ''}</div>` : ''}
  ${historyView(d.history)}
  ${activityView()}
</section>`;
  };

  const adviceView = (title: string, detail: string, tone: string) => `<div class="route-advice is-${tone}"><p class="route-advice-title"><strong>${esc(title)}</strong></p><p>${esc(detail)}</p></div>`;

  const activeView = () => {
    const rules = state.activeRules;
    const teams = state.data?.teams;
    const heading = `<h3 id="lp-h-active">Active rules in ${project}${rules?.length ? ` <span class="route-count">${rules.length}</span>` : ''}</h3>`;
    const paused = state.paused ? `<div class="project-notice route-paused" id="route-paused" tabindex="-1" role="status"><p>Paused “${esc(state.paused.term)}” → ${esc(state.paused.team)}. It recommends nothing now. To bring it back, measure it again and approve it.${state.loadError ? ' The pause is saved. Only the refresh failed: select Refresh to update the decisions.' : ''}</p><button type="button" class="btn btn-card" data-act="route-remeasure">Measure it again</button></div>` : '';
    const error = state.pauseError ? `<p class="project-error" id="route-pause-msg" tabindex="-1" role="alert">${esc(state.pauseError)}</p>` : '';
    if (rules === null) return `<div class="route-active" aria-labelledby="lp-h-active">${heading}<p class="project-error">Active rules could not be read: ${esc(UNEXPECTED)}</p></div>`;
    const manage = state.data?.canManage ?? false;
    const approved = state.data?.history.some((h) => h.choice === 'approve') ?? false;
    const items = rules.map((r) => {
      const gone = teams !== undefined && !teams.includes(r.team);
      const confirming = state.confirmPause === r.id;
      return `<li class="route-rule${gone ? ' is-gone' : ''}${confirming ? ' is-confirming' : ''}">
  <p class="route-rule-text"><span class="route-term">“${esc(r.term)}”</span> → <strong>${esc(r.team)}</strong> <span class="route-when">· approved <time datetime="${esc(r.at)}">${day(r.at)}</time></span></p>
  ${gone ? `<p class="route-gone">${esc(r.team)} is no longer a component of ${project}, so this rule recommends nothing. Pause it, or add the component back in Jira.</p>` : ''}
  ${confirming ? `<div class="route-confirm" role="group" aria-label="Confirm pause">
    <p>Pause “${esc(r.term)}” → ${esc(r.team)}? New titles that mention “${esc(r.term)}” will no longer be recommended to ${esc(r.team)}. Jira issues, rule decisions and shared tests stay as they are. To bring it back, you will measure it again and approve it.</p>
    <div class="project-actions"><button type="button" class="btn btn-ink" data-act="route-pause-confirm"${state.pausing ? ' aria-disabled="true"' : ''}>${state.pausing ? 'Pausing…' : 'Pause rule'}</button><button type="button" class="btn btn-card" data-act="route-pause-cancel">Keep it active</button></div>
  </div>` : !manage ? '' : `<button type="button" class="btn btn-card route-pause" data-act="route-pause" data-id="${esc(r.id)}" aria-label="Pause rule “${esc(r.term)}” to ${esc(r.team)}">Pause</button>`}
</li>`;
    }).join('');
    return `<div class="route-active" aria-labelledby="lp-h-active">${heading}
  ${rules.length ? `<p class="project-hint">Used for recommendations after shared tests. Each rule stays active until someone pauses it or approves another rule for the same words.</p> <ul class="route-rules">${items}</ul>${manage ? '' : '<p class="project-hint">Only a project administrator can pause a rule.</p>'}` : `<p class="project-hint">${approved ? 'No rule is active. Past approvals stay in the history even when a rule was paused or approved before recommendations were available. ' : state.paused || state.audit?.some((a) => a.action === 'pause') ? 'No rule is active. ' : 'No rule is active yet. '}Anyone in the project can measure a rule. Only a project administrator can approve one to enable recommendations.</p>`}
  ${error}${paused}
</div>`;
  };

  const drawResult = (html: string, suggested = false) => { state.suggested = suggested; draw('result', html); };
  /** An answer given under other rules would mislead: replace it with a prompt to ask again. */
  const rulesChanged = () => {
    state.paymentsSeen = false;
    suggestSeq += 1;
    if (state.suggesting || state.suggested) drawResult('<p class="project-hint">Active rules changed. Suggest again to see the current answer.</p>');
    state.suggesting = false;
    onChanged('rules');
  };
  const drawActive = () => draw('active', activeView());
  const drawHead = () => draw('head', headView());
  const drawList = () => draw('list', listView());
  const drawRule = () => draw('rule', ruleView());
  const drawGuide = () => draw('guide', guideView());
  const drawAll = () => { drawGuide(); drawHead(); drawList(); drawRule(); drawActive(); };

  // ── actions ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** A rule draft from the first pattern, only when the person has not started writing one. */
  function proposeFromPattern() {
    const previous = state.ruleSource;
    const patterns = state.data?.patterns ?? [];
    state.ruleSource = patterns.find(p =>
      previous && p.from === previous.from && p.to === previous.to && p.terms[0] === previous.terms[0]
    ) ?? null;
    const p = patterns[0];
    if (!p || state.term.trim() || state.ruleTeam) return;
    // A word the team already rejected for this component is not offered again by itself; the person may still type it.
    state.ruleSource = p;
    state.term = p.terms.find((t) => !rejection({ term: t, team: p.to })) ?? p.terms[0]!;
    state.ruleTeam = p.to;
  }

  function clearReport() {
    measureSeq += 1;
    state.measuring = false;
    state.report = null;
    state.revision = '';
    state.decisionError = '';
  }

  let lastInputs: string | undefined;
  async function load(fromPerson = false): Promise<void> {
    const seq = ++loadSeq;
    state.loading = true;
    state.loadError = '';
    drawHead();
    const reply = await call(invoke, { op: 'routing' });
    if (seq !== loadSeq) return;
    state.loading = false;
    const data = reply.ok ? parseRouting(reply.body) : null;
    if (data) {
      const next = reply.ok ? parseActiveRules(reply.body.activeRules) : null;
      // Include tests outside the visible decisions and the coverage shown in the report.
      const inputs = JSON.stringify([data.teams, data.decisions, reply.ok && reply.body.tests,
        data.scanned, data.excluded, data.truncated, next]);
      const changed = lastInputs !== undefined && inputs !== lastInputs;
      lastInputs = inputs;
      state.data = data;
      if (changed && JSON.stringify(next) !== JSON.stringify(state.activeRules)) {
        rulesChanged();
        state.paused = null;
        state.approved = null;
        state.decisionNotice = '';
      }
      state.activeRules = next;
      state.audit = reply.ok ? parseAudit(reply.body.audit) : null;
      if (state.confirmPause && !state.activeRules?.some((r) => r.id === state.confirmPause)) state.confirmPause = null;
      proposeFromPattern();
      if (changed && (state.report || state.measuring)) {
        clearReport();
        state.decisionNotice = 'Decisions or shared tests changed. Measure the rule again before deciding.';
      }
    } else state.loadError = `Decisions could not be ${state.data ? 'refreshed' : 'read'}: ${reply.ok ? UNEXPECTED : reply.error}`;
    drawAll();
    if (fromPerson) focus('#lp-refresh');
  }

  function openRow(key: string, keep: boolean, pick?: string) {
    const d = state.data?.decisions.find((x) => x.key === key);
    if (!d || state.saving) return;
    state.open = { key, revision: d.revision };
    state.choice = keep ? d.jira ?? '' : pick ?? d.test?.team ?? '';
    // The guide (`pick`) suggests an editable reason; a manual Correct leaves it to the person.
    state.reason = keep ? `Jira’s choice is right: ${d.jira} owns this work.` : pick ? quickReasons(state.data!, d, pick)[0] ?? '' : d.test?.reason ?? '';
    state.rowError = '';
    state.saved = null;
    drawList();
    focus(keep ? '#lp-save' : `#lp-team-${pick ? state.data?.teams.indexOf(pick) ?? 0 : 0}`);
  }

  async function save(): Promise<void> {
    const draft = state.open;
    if (!draft || state.saving) return;
    const d = state.data?.decisions.find((x) => x.key === draft.key);
    if (!d) return;
    if (draft.revision !== d.revision) {
      state.rowError = 'This ticket or its test changed. Cancel and reopen it to review the latest decision.';
      drawList();
      return focus('#lp-row-msg');
    }
    if (!state.choice || !state.reason.trim()) {
      state.rowError = !state.choice ? 'Choose a component first.' : reasonRequired;
      drawList();
      return focus('#lp-row-msg');
    }
    const choice = state.choice;
    state.saving = true;
    state.rowError = '';
    drawList();
    const reply = await call(invoke, { op: 'save', key: d.key, team: choice, reason: state.reason.trim(), revision: draft.revision });
    state.saving = false;
    if (!reply.ok) {
      state.rowError = reply.error;
      drawList();
      return focus('#lp-row-msg');
    }
    state.open = null;
    // Ask the existing check what it now answers for Jira's choice and for the saved one.
    const teams = [...new Set([d.jira, choice].filter((t): t is string => t !== null))];
    const checks: CheckLine[] = [];
    let checkError = '';
    for (const t of teams) {
      const r = await call(invoke, { op: 'check', key: d.key, team: t });
      const verdict = r.ok ? r.body.verdict : null;
      if (r.ok && (verdict === 'pass' || verdict === 'blocked' || verdict === 'untested')) checks.push({ team: t, verdict, origin: checkOrigin(r.body) });
      else checkError = r.ok ? 'The check sent no verdict.' : `The check could not run: ${r.error}`;
    }
    state.saved = { key: d.key, team: choice, jira: d.jira, checks, checkError };
    onChanged();
    await load();
    focus('#lp-check');
  }

  async function measure(): Promise<void> {
    if (state.measuring) return;
    const rule = { term: state.term.trim(), team: state.ruleTeam };
    if (!rule.term || !rule.team) {
      state.measureError = !rule.term ? 'Write a title word or pair.' : 'Choose a component.';
      drawRule();
      return focus('#lp-measure-msg');
    }
    clearReport();
    const seq = measureSeq;
    state.measuring = true;
    state.measureError = '';
    state.decisionNotice = '';
    state.approved = null;
    // In the sample, the “Saved” card has led here; once the next step runs it no longer describes the page.
    if (demo && state.saved) { state.saved = null; drawList(); }
    drawRule();
    const reply = await call(invoke, { op: 'simulate', rule });
    if (seq !== measureSeq) return;
    state.measuring = false;
    const report = reply.ok ? parseReport(reply.body.report) : null;
    if (report && reply.ok && str(reply.body.revision)) {
      state.report = report;
      state.revision = reply.body.revision;
      state.term = report.rule.term;
      state.measured.add(report.rule.term.toLowerCase());
    } else state.measureError = reply.ok ? UNEXPECTED : reply.error;
    drawRule();
    drawGuide();
    focus(state.report ? '#lp-verdict' : '#lp-measure-msg');
  }

  async function decide(choice: 'approve' | 'reject'): Promise<void> {
    const r = state.report;
    if (!r || state.deciding) return;
    if (choice === 'approve' && r.blockers.length) {
      state.decisionError = 'Approval is blocked by the measure above. Reject the rule or change it and measure again.';
      drawRule();
      return focus('#lp-decision-msg');
    }
    if (choice === 'approve' && r.counts.breaks > 0 && !state.decisionReason.trim()) {
      state.decisionError = `Explain why changing ${plural(r.counts.breaks, 'decision')} recorded in Jira is acceptable.`;
      drawRule();
      return focus('#lp-decision-reason');
    }
    state.deciding = true;
    state.decisionError = '';
    drawRule();
    const reply = await call(invoke, { op: 'decide', rule: r.rule, choice, reason: state.decisionReason.trim(), revision: state.revision });
    state.deciding = false;
    if (!reply.ok) {
      state.decisionError = reply.error;
      drawRule();
      return focus('#lp-decision-msg');
    }
    const rules = parseActiveRules(reply.body.activeRules);
    if (rules && reply.body.activeRules !== undefined) state.activeRules = rules;
    const active = rules?.some(item => item.term === r.rule.term && item.team === r.rule.team);
    state.approved = choice === 'approve' && active ? r.rule : null;
    state.decisionReason = '';
    if (choice === 'reject') {
      state.decisionNotice = `Rejected: ${r.text} Recorded for ${projectKey}. No rule was activated or paused.`;
    } else if (active) {
      state.decisionNotice = `Approved: ${r.text} Recorded for ${projectKey}. Active now: new tickets whose title mentions “${r.rule.term}” are recommended to ${r.rule.team}. Nothing was written to Jira.`;
    } else {
      state.decisionNotice = 'Approval recorded. Activation could not be confirmed. Refresh to see the current rules.';
    }
    state.paused = null;
    if (choice === 'approve') rulesChanged();
    clearReport();
    drawActive();
    await load();
    focus('#lp-decision-done');
  }

  async function suggest(): Promise<void> {
    const title = state.routeTitle.trim();
    const problem = titleProblem(state.routeTitle);
    if (problem) {
      drawResult(`<p class="project-error">${esc(problem)}</p>`);
      return focus('#route-title');
    }
    const seq = ++suggestSeq;
    state.suggesting = true;
    drawResult('<p class="project-hint">Checking active rules…</p>');
    const reply = await call(invoke, { op: 'suggest', title });
    if (seq !== suggestSeq) return;
    state.suggesting = false;
    const s = reply.ok ? parseSuggestion(reply.body) : null;
    if (s) {
      const a = describeSuggestion(s, 'This title', state.data?.teams);
      drawResult(`<p class="route-for">For “${esc(title)}”</p>${adviceView(a.title, a.detail, a.tone)}`, true);
      // The walkthrough ends on seeing the approved rule send a title to Payments, not on any attempt.
      if (!state.paymentsSeen && s.source === 'rule' && s.team === SHOP.team && s.matches.some((r) => r.term === SHOP.narrow)) {
        state.paymentsSeen = true;
        drawGuide();
      }
    } else drawResult(`<p class="project-error">No recommendation could be made: ${esc(reply.ok ? UNEXPECTED : reply.error)}</p>`);
  }

  async function pause(): Promise<void> {
    const rule = state.activeRules?.find((r) => r.id === state.confirmPause);
    if (!rule || state.pausing) return;
    state.pausing = true;
    state.pauseError = '';
    drawActive();
    const reply = await call(invoke, { op: 'pauseRule', id: rule.id });
    state.pausing = false;
    const rules = reply.ok ? parseActiveRules(reply.body.activeRules) : null;
    if (!reply.ok || !rules) {
      state.pauseError = `The rule was not paused: ${reply.ok ? UNEXPECTED : reply.error}`;
      drawActive();
      return focus('#route-pause-msg');
    }
    state.activeRules = rules;
    state.confirmPause = null;
    state.paused = rule;
    clearReport();
    state.decisionNotice = '';
    state.approved = null;
    drawRule();
    rulesChanged();
    drawActive();
    drawGuide();
    await load();
    focus('#route-paused');
  }

  // ── wiring ───────────────────────────────────────────────────────────────────────────────────────────────────
  const target = (event: Event) => (event.target ?? null) as Target | null;
  region.addEventListener('click', (event) => {
    const el = target(event)?.closest?.('[data-act]');
    const data = el?.dataset ?? {};
    switch (data.act) {
      case 'loop-refresh': if (!state.loading) void load(true); break;
      case 'loop-filter': state.filter = (data.filter as Filter) ?? 'todo'; state.open = null; drawHead(); drawList(); focus(`[data-filter="${state.filter}"]`); break;
      case 'loop-keep': openRow(data.key ?? '', true); break;
      case 'loop-correct': openRow(data.key ?? '', false); break;
      case 'loop-cancel': {
        const key = state.open?.key;
        state.open = null;
        drawList();
        if (key) focus(`[data-act="loop-correct"][data-key="${key}"]`);
        break;
      }
      case 'loop-reason': state.reason = data.reason ?? ''; drawList(); focus('#lp-reason'); break;
      case 'loop-pattern': {
        const p = state.data?.patterns[Number(data.index)];
        if (p) { state.ruleSource = p; state.term = p.terms[0]!; state.ruleTeam = p.to; clearReport(); drawRule(); focus('#lp-term'); }
        break;
      }
      case 'loop-term': {
        // A chip is a word the selected pattern's corrections share: it also restores where they moved to.
        // The person can still pick another component afterwards.
        state.term = data.term ?? '';
        const p = state.ruleSource;
        if (p?.terms.includes(state.term)) state.ruleTeam = p.to;
        if (state.report || state.measuring) clearReport();
        drawRule();
        focus('#lp-term');
        break;
      }
      case 'loop-decide': if (data.choice === 'approve' || data.choice === 'reject') void decide(data.choice); break;
      case 'loop-alternative': {
        const a = state.report?.alternative;
        if (!a || state.measuring) break;
        state.term = a.rule.term;
        state.ruleTeam = a.rule.team;
        void measure();
        break;
      }
      case 'route-try': focus('#route-title'); break;
      case 'guide-next': nextStep()?.go(data.run === 'measure'); break;
      case 'route-pause': state.confirmPause = data.id ?? null; state.pauseError = ''; state.paused = null; drawActive(); focus('[data-act="route-pause-confirm"]'); break;
      case 'route-pause-cancel': {
        const id = state.confirmPause;
        state.confirmPause = null;
        drawActive();
        if (id) focus(`[data-act="route-pause"][data-id="${id}"]`);
        break;
      }
      case 'route-pause-confirm': void pause(); break;
      case 'route-remeasure': {
        const p = state.paused;
        if (!p) break;
        state.term = p.term;
        state.ruleTeam = p.team;
        state.ruleSource = null;
        clearReport();
        drawRule();
        focus('#lp-measure');
        break;
      }
    }
  });
  // The guide may move the focus onto Approve rule: a held key repeating from Show me must not press it.
  region.addEventListener('keydown', (event) => {
    if (event.repeat && event.key === 'Enter' && target(event)?.closest?.('[data-act]')?.dataset?.act === 'loop-decide') event.preventDefault();
  });
  region.addEventListener('submit', (event) => {
    const form = target(event)?.closest?.('form[data-form]')?.dataset?.form;
    if (form === 'loop-save') { event.preventDefault(); void save(); }
    else if (form === 'loop-rule') { event.preventDefault(); void measure(); }
    else if (form === 'loop-decide') event.preventDefault();
    else if (form === 'route-try') { event.preventDefault(); void suggest(); }
  });
  const rulePreview = () => (state.term.trim() && state.ruleTeam
    ? `Route tickets whose title mentions “${state.term.trim().toLowerCase()}” to ${state.ruleTeam}.`
    : 'Choose a word and a component to read the rule.');
  const sync = (event: Event) => {
    const t = target(event);
    const value = t?.value ?? '';
    if (t?.name === 'loop-team') {
      if (state.choice === value) return;
      state.choice = value;
      drawList();
      focus(`#lp-team-${state.data?.teams.indexOf(value) ?? 0}`);
    } else if (t?.name === 'loop-reason') state.reason = value;
    else if (t?.name === 'loop-decision-reason') state.decisionReason = value;
    else if (t?.name === 'route-title' && state.routeTitle !== value) {
      state.routeTitle = value;
      suggestSeq += 1;
      state.suggesting = false;
      drawResult('');
    }
    else if (t?.name === 'loop-term' || t?.name === 'loop-rule-team') {
      const before = [state.term, state.ruleTeam].join('\n');
      if (t.name === 'loop-term') state.term = value; else state.ruleTeam = value;
      if (before === [state.term, state.ruleTeam].join('\n')) return;
      if (state.report || state.measuring) { clearReport(); drawRule(); focus(t.name === 'loop-term' ? '#lp-term' : `#lp-rule-team-${state.data?.teams.indexOf(value) ?? 0}`); }
      else draw('preview', previewView());
    }
  };
  // `toggle` does not bubble: listen while it is captured.
  region.addEventListener('toggle', (event) => {
    const el = target(event);
    if (el?.closest?.('details.loop-activity') === el) state.activityOpen = (el as { open?: boolean }).open === true;
  }, true);
  region.addEventListener('input', sync);
  region.addEventListener('change', sync);

  drawAll();
  void load();
  return { refresh: () => { void load(); } };
}
