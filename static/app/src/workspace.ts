import { mountProject } from './project-view.ts';
import { mountLoop } from './project-loop.ts';
import { mountProjectEntry, type PageMount } from './project-welcome.ts';
import type { ProjectConnection } from './project-bridge.ts';
import { teamName } from './teams.ts';
import { localTime, versionName } from './version-name.ts';
export { versionName } from './version-name.ts';
import { verdictView } from './verdict-view.ts';
import { readingSheet, homePage, evidence, icon, option, replayMap, penSketch, agentSketch } from './review-surface.ts';
import { ticketGuide } from './ticket-guide.ts';
import { coachHeader, coachCard, reasonChips, sessionEnd } from './coach-view.ts';
import { quickReasons, sessionProgress, sessionSummary, startSession } from './coaching.ts';
import { lesson } from './lesson.ts';
import { bindSwipe } from './deck.ts';
import { ticketsFor, type InboxFilter } from './inbox.ts';
// Takeover workspace. `render` draws the controller's ViewModel; this module keeps only visual navigation and
// unsaved input (selected ticket, editor text, reasons). The view rules below are pure and tested with `node --test`.
import { recordedRouting } from './routing-data.ts';
import { sentenceDiff } from './diff.ts';
import type { Action, AgentState, Correction, Report, Version, ViewModel } from './takeover-types.ts';

/** The public demo's ShopFlow engine and six tickets, loaded on demand and kept in memory: no Jira, no storage. */
const loadSample = async () => {
  const [{ shopProject }, { default: csv }] = await Promise.all([import('../scripts/shop.mjs'), import('../fixtures/shop-demo.csv?raw')]);
  return shopProject(csv) as (payload: Record<string, unknown>) => Promise<unknown>;
};

const CASES = recordedRouting.cases;
const CASE = new Map(CASES.map((c) => [c.issueKey, c]));
const TEAMS: readonly string[] = recordedRouting.labels;
const INCIDENT = recordedRouting.incident;
const TOTAL = CASES.length;

// ---------- View rules (pure) ----------

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Where the answers come from, said every time they are shown. */
export function provenance(v: Version): string {
  if (v.source === 'local') {
    const at = localTime(v.id);
    return `Replayed in this browser${at ? ` at ${at}` : ''} with the local model, free, on all ${TOTAL} tickets.`;
  }
  const when = v.id === 'A' || v.id === 'B' ? ` on ${day(recordedRouting.recordedOn)}` : '';
  return `Recorded${when} with ${recordedRouting.model}, not re-run here.`;
}

export function referenceOf(state: AgentState, issueKey: string): { team: string; correction: Correction | null } {
  const correction = state.corrections.find((c) => c.issueKey === issueKey) ?? null;
  return { team: correction?.team ?? CASE.get(issueKey)?.jira ?? '', correction };
}

export function agreement(state: AgentState, v: Version): number {
  return CASES.filter((c) => v.answers[c.issueKey] === referenceOf(state, c.issueKey).team).length;
}

/** Fixed Jira labels keep this comparison independent of newly saved corrections. */
export function agentProgress(state: AgentState) {
  const baseline = CASES.filter(c => c.answers[0] === c.jira).length;
  const active = CASES.filter(c => state.active.answers[c.issueKey] === c.jira).length;
  const held = state.corrections.filter(c => state.active.answers[c.issueKey] === c.team).length;
  return { baseline, active, held };
}

function progressSummary(state: AgentState, link = false) {
  const { baseline, active, held } = agentProgress(state);
  const tests = state.corrections.length;
  return `<section class="sheet stock"><h2>How your agent is doing</h2>
    <p class="instructions"><strong>${active}/${TOTAL}</strong> match the original Jira decisions.${state.active.id === 'A' ? '' : ` Version A matched ${baseline}/${TOTAL}.`}${tests ? ` With your saved decisions, the active agent matches <strong>${agreement(state,state.active)}/${TOTAL}</strong>.` : ''}</p>
    <p class="sec-note">${tests === 1 ? `The active agent ${held ? 'matches' : 'misses'} your saved decision. Every new version must match it.` : tests ? `${held} of ${tests} saved decisions already match the active agent. Every new version must match all ${tests}.` : 'Review a disagreement to create your first test.'}</p>
    ${link ? '<a class="text-btn" href="#agent">See instructions and saved decisions →</a>' : ''}</section>`;
}

export type Outcome = 'conflict' | 'broken' | 'fixed' | 'moved';

export interface MovedRow { issueKey: string; summary: string; before: string; after: string; reference: string; yours: boolean; outcome: Outcome }

const RANK: Record<Outcome, number> = { conflict: 0, broken: 1, fixed: 2, moved: 3 };

function outcomeOf(report: Report, key: string): Outcome {
  if (report.conflicts.includes(key)) return 'conflict';
  if (report.lost.includes(key)) return 'broken';
  if (report.gained.includes(key)) return 'fixed';
  return 'moved';
}

/** Every decision the candidate moves, plus any protected test it fails, worst first. */
export function movedRows(state: AgentState, candidate: Version, report: Report): MovedRow[] {
  const keys = [...new Set([...report.conflicts, ...report.changed])];
  return keys
    .map((issueKey): MovedRow => {
      const ref = referenceOf(state, issueKey);
      return {
        issueKey,
        summary: CASE.get(issueKey)?.input.summary ?? '',
        before: state.active.answers[issueKey] ?? '',
        after: candidate.answers[issueKey] ?? '',
        reference: ref.team,
        yours: ref.correction !== null,
        outcome: outcomeOf(report, issueKey),
      };
    })
    .sort((a, b) => RANK[a.outcome] - RANK[b.outcome] || b.issueKey.localeCompare(a.issueKey));
}

export interface Cell { issueKey: string; before: boolean; after: boolean | null; outcome: Outcome | null; yours: boolean }

/** One cell per replayed ticket: does the active agent agree with the reference, and the candidate (null while unknown)? */
export function behaviourCells(state: AgentState, candidate: Version | null, report: Report | null): Cell[] {
  const moved = new Set(report ? [...report.changed, ...report.conflicts] : []);
  return CASES.map((c) => {
    const ref = referenceOf(state, c.issueKey);
    return {
      issueKey: c.issueKey,
      before: state.active.answers[c.issueKey] === ref.team,
      after: candidate ? candidate.answers[c.issueKey] === ref.team : null,
      outcome: report && moved.has(c.issueKey) ? outcomeOf(report, c.issueKey) : null,
      yours: ref.correction !== null,
    };
  });
}

/** `approve` and `reject` say why each is unavailable ('' when allowed); `reasonMissing` is the only fix the human still owes. */
export interface DecisionGate { approve: string; reject: string; needsReason: boolean; reasonMissing: boolean }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sameVersion = (x: Version, y: Version) => x.skill === y.skill && CASES.every((c) => x.answers[c.issueKey] === y.answers[c.issueKey]);

/**
 * Why approval or rejection is unavailable ('' when allowed). A decision always concerns the replayed text on screen:
 * once the text is edited, the old report can no longer be approved or rejected until a replay or a discard.
 */
export function decisionGate(vm: ViewModel, text: string, reason: string): DecisionGate {
  const { candidate, report, state, busy } = vm;
  let both = '';
  if (busy) both = busy === 'replay' ? 'A replay is running. Wait for it, or stop it.' : 'A proposal is being written. Wait for it, or stop it.';
  else if (!candidate || !report) both = text !== state.active.skill ? 'These instructions have not been replayed. Replay them to see what they change.' : 'Nothing to decide yet. Load a proposal or edit the instructions.';
  else if (text !== candidate.skill) both = `Your edits have not been replayed. Replay them, or discard them to decide on ${versionName(candidate)}.`;
  if (both || !candidate || !report) return { approve: both, reject: both, needsReason: false, reasonMissing: false };
  const needsReason = report.lost.length > 0 && !report.conflicts.length;
  let approve = '';
  if (sameVersion(candidate, state.active)) approve = `${versionName(candidate)} is already the active agent.`;
  else if (report.conflicts.length) approve = `${versionName(candidate)} fails your saved ${report.conflicts.length === 1 ? 'test' : 'tests'} ${report.conflicts.join(', ')}. It cannot be activated.`;
  const reasonMissing = !approve && needsReason && !reason.trim();
  if (reasonMissing) approve = `Give a reason: this change breaks ${plural(report.lost.length, 'ticket')} that the active agent gets right.`;
  return { approve, reject: '', needsReason, reasonMissing };
}

export type Step = 'correct' | 'propose' | 'decide';

export interface Guide { title: string; next: string; step: Step; done: Record<Step, boolean> }

/** The page's one question and the next useful action, from the controller's state and the editor text. */
export function guide(vm: ViewModel, text: string): Guide {
  const { state, candidate, report, busy } = vm;
  const active = versionName(state.active);
  const done = { correct: state.corrections.length > 0, propose: !!candidate && text === candidate.skill, decide: state.history.length > 0 && !candidate };
  const n = state.corrections.length;
  if (busy === 'suggest') return { title: 'Writing a proposal from your corrections', next: `The local model reads your ${n === 1 ? 'correction' : `${n} corrections`} and rewrites the active instructions. You review and replay the text before any decision.`, step: 'propose', done };
  if (busy === 'replay') return { title: `Replaying ${TOTAL} past tickets`, next: 'Each ticket goes to the model as Jira knew it when a person routed it. Nothing changes until you decide.', step: 'propose', done };
  if (candidate && report && text === candidate.skill) {
    const name = versionName(candidate);
    if (report.conflicts.length) return { title: `${name} fails your saved test`, next: `It routes ${report.conflicts.join(', ')} against your correction, so it cannot be activated. Reject it, or try another proposal.`, step: 'decide', done };
    if (sameVersion(candidate, state.active)) return { title: `${name} is already active`, next: 'Load another proposal, or edit the instructions and replay them.', step: 'propose', done };
    const moved = report.changed.length;
    const tail = moved ? `: ${plural(report.gained.length, 'fix', 'fixes')}, ${report.lost.length ? `${plural(report.lost.length, 'ticket')} broken` : 'nothing broken'}.` : '. Only the wording differs.';
    return { title: `Should ${name} replace ${active}?`, next: `It moves ${moved} of ${TOTAL} past decisions${tail}`, step: 'decide', done };
  }
  if (text !== (candidate?.skill ?? state.active.skill)) return { title: 'Replay your instructions', next: candidate ? `The impact on screen belongs to ${versionName(candidate)}, not to your text. Approval waits for a replay on the ${TOTAL} tickets.` : `Nothing is known about this text until it runs on the ${TOTAL} past tickets.`, step: 'propose', done };
  if (!n && !state.history.length) return { title: `${active} is active`, next: `Start with ${INCIDENT}: the active agent sent it to the wrong team. Correct it and it becomes a test.`, step: 'correct', done };
  return { title: `${active} is active`, next: n ? `Your ${plural(n, 'saved test')} will judge every proposal. Load a recorded one or write your own.` : 'Load a recorded proposal or write your own.', step: 'propose', done };
}

// ---------- Rendering ----------

const originNames = { inbox: 'tickets', review: 'proposal', cards: 'review', agent: 'agent', history: 'history' };
type TicketOrigin = keyof typeof originNames;

// Preserve links from earlier releases, where #review opened the proposal.
function pageId(hash: string) {
  const part = hash.slice(1);
  if (part === 'review-cards') return 'cards';
  if (part === 'proposal') return 'review';
  if (part === 'tickets') return 'inbox';
  return part;
}

function pageSlug(id: TicketOrigin) {
  return id === 'cards' ? 'review-cards' : originNames[id];
}

export function ticketOrigin(hash: string, previous: TicketOrigin): TicketOrigin {
  const page = pageId(hash);
  if (CASE.has(page)) return previous;
  if (!page) return 'cards';
  return Object.hasOwn(originNames, page) ? page as TicketOrigin : 'inbox';
}

export function nextInQueue(state: AgentState, key: string, query: string, filter: InboxFilter) {
  const queue = ticketsFor(state, query, filter);
  const index = queue.findIndex(c => c.issueKey === key);
  if (index < 0 && filter === 'pending') {
    const order = ticketsFor(state, '', 'all').map(c => c.issueKey);
    return (queue.find(c => order.indexOf(c.issueKey) > order.indexOf(key)) ?? queue[0])?.issueKey;
  }
  return (queue[index + 1] ?? queue.find(c => c.issueKey !== key))?.issueKey;
}

/** Keep the same row, then the next surviving row or the preceding one at the end. */
export function returnRow(previous: string[], key: string, visible: string[]) {
  if (visible.includes(key)) return key;
  const index = previous.indexOf(key);
  if (index < 0) return undefined;
  return previous.slice(index + 1).find(k => visible.includes(k))
    ?? previous.slice(0, index).reverse().find(k => visible.includes(k));
}

type ImpactFilter = 'changed' | 'saved' | 'all';
interface Ui {
  impact: ImpactFilter;
  project: ProjectConnection;
  queue: string[];
  missingReason: boolean;
  deck: ReturnType<typeof freshDeck>;
  query: string;
  filter: InboxFilter;
  returnTo: TicketOrigin;
  vm: ViewModel;
  act: (action: Action) => void;
  selected: string;
  editing: boolean;
  changing: string | null;
  unfold: boolean;
  text: string;
  lastDraft: string | null;
  generated: boolean;
  prevBusy: ViewModel['busy'];
  reason: string;
  historyLength: number;
  team: Record<string, string>;
  why: Record<string, string>;
  confirmReset: boolean;
  resetTimer: ReturnType<typeof setTimeout> | undefined;
  focus: string | null;
}

const uis = new WeakMap<HTMLElement, Ui>();

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const attr = (on: boolean, name: string) => (on ? ` ${name}` : '');
const team = (t: string) => `<span class="team">${esc(teamName(t) || 'none')}</span>`;
const stamp = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const OUTCOME: Record<Outcome, string> = { conflict: 'Fails your test', broken: 'Broken', fixed: 'Fixed', moved: 'Still wrong' };

export function render(root: HTMLElement, vm: ViewModel, act: (action: Action) => void, project: ProjectConnection): void {
  let ui = uis.get(root);
  if (!ui) {
    ui = {
      project, impact: 'changed', deck: freshDeck(), queue: [], missingReason: false, ...restoreInbox(), returnTo: 'inbox',
      vm, act, selected: route() === 'ticket' ? location.hash.slice(1) : INCIDENT, editing: false, changing: null, unfold: false, text: vm.draft, lastDraft: vm.draft, generated: false, prevBusy: vm.busy,
      reason: '', historyLength: vm.state.history.length, team: {}, why: {}, confirmReset: false, resetTimer: undefined, focus: null,
    };
    uis.set(root, ui);
    bind(root, ui);
    const current = ui;
    window.addEventListener('hashchange', (event) => {
      root.querySelector<HTMLDialogElement>('dialog[open]')?.close();
      current.missingReason = false;
      const previousQueue = current.queue;
      if (route() === 'ticket') {
        current.selected = location.hash.slice(1);
        current.returnTo = ticketOrigin(new URL(event.oldURL).hash, current.returnTo);
      }
      current.focus = route() === 'ticket' ? '#case-title' : '#ws-title';
      paint(root, current);
      const returning = CASE.has(new URL(event.oldURL).hash.slice(1));
      const key = returnRow(previousQueue, current.selected, current.queue);
      const row = returning && route() === 'review'
        ? root.querySelector<HTMLElement>(`.moves [data-key="${current.selected}"]`)
        : returning && route() === 'inbox' ? root.querySelector<HTMLElement>(key ? `.queue li[data-key="${key}"] a` : '#ticket-search') : null;
      if (row) {
        row.focus();
        row.scrollIntoView({ block: 'center' });
      } else window.scrollTo(0, 0);
    });
  }
  if (vm.candidate?.id !== ui.vm.candidate?.id) { ui.reason = ''; ui.impact = 'changed'; }
  if (vm.error && vm.error !== ui.vm.error && document.activeElement?.id !== 'skill-text') ui.focus = '[role="alert"]';
  ui.vm = vm;
  ui.act = act;
  if (vm.draft !== ui.lastDraft || vm.candidate?.skill === vm.draft && ui.generated) {
    ui.generated = ui.prevBusy === 'suggest' && !vm.candidate;
    ui.text = vm.draft;
    ui.lastDraft = vm.draft;
  }
  if (vm.state.history.length !== ui.historyLength) {
    ui.historyLength = vm.state.history.length;
    ui.reason = '';
  }
  ui.prevBusy = vm.busy;
  paint(root, ui);
}

function paint(root: HTMLElement, ui: Ui): void {
  // Patch only this module's own host: the controller may place other nodes in root.
  let host = root.querySelector<HTMLElement>(':scope > .ws');
  if (!host) {
    host = document.createElement('div');
    host.className = 'ws';
    root.prepend(host);
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = view(ui);
  patchChildren(host, tpl.content);
  const live = host.querySelector<HTMLElement>('#project-host');
  if (live && !live.firstChild) {
    const page: PageMount = (h, invoke, key, options) => mountProject(h, invoke, key, mountLoop, options);
    // A real Jira project may be empty: offer the ShopFlow sample there. The public demo and the offline page are unchanged.
    if (ui.project.key && import.meta.env.MODE !== 'demo') mountProjectEntry(live, ui.project.call, ui.project.key, { page, sample: loadSample });
    else mountProject(live, ui.project.call, ui.project.key, mountLoop);
  }
  const slot = host.querySelector('#agent-tools');
  if (import.meta.env.DEV && slot) {
    const active = ui.vm.state.active;
    void import('./try-agent.ts').then(({ tryAgent }) => {
      if (slot.isConnected && active === ui.vm.state.active && !slot.firstChild) slot.append(tryAgent(active));
    });
  }
  if (ui.focus) {
    const target = root.querySelector<HTMLElement>(ui.focus) ?? host.querySelector<HTMLElement>('#coach-card-title');
    if (target) {
      ui.focus = null;
      target.focus();
    }
  }
}

function freshDeck() {
  return { keys: [] as string[], dismissed: [] as string[], skipped: [] as string[], last: '', priority: '', key: '', choice: '', reason: '', active: '' };
}

const roundKey = 'takeover.round.v1';
function saveRound(deck: Ui['deck']) {
  const { active, keys, dismissed, skipped, last, key, choice, reason, priority } = deck;
  try { sessionStorage.setItem(roundKey, JSON.stringify({ active, keys, dismissed, skipped, last, key, choice, reason, priority })); }
  catch { /* The in-memory round still works when storage is disabled. */ }
}

function openRound(state: AgentState) {
  const deck = { ...freshDeck(), active: state.active.id, keys: startSession(state).keys };
  try {
    const saved = JSON.parse(sessionStorage.getItem(roundKey) ?? 'null');
    const valid = (list: unknown) => Array.isArray(list) && list.every(x => typeof x === 'string');
    if (saved?.active === deck.active && valid(saved.keys) && saved.keys.length && saved.keys.length <= 5 &&
        saved.keys.every((key: string) => CASE.has(key)) && valid(saved.skipped) && valid(saved.dismissed)) {
      deck.keys = saved.keys;
      deck.skipped = saved.skipped;
      deck.dismissed = saved.dismissed;
      if (deck.keys.includes(saved.last) && state.corrections.some(c => c.issueKey === saved.last)) deck.last = saved.last;
      if (deck.keys.includes(saved.priority)) deck.priority = saved.priority;
      if (deck.keys.includes(saved.key) && TEAMS.includes(saved.choice) && typeof saved.reason === 'string') {
        deck.key = saved.key;
        deck.choice = saved.choice;
        deck.reason = saved.reason.slice(0, 500);
      }
    }
  } catch { /* Invalid or unavailable session storage. */ }
  return deck;
}

function cards(ui: Ui): string {
  const { state, busy } = ui.vm;
  if (ui.deck.active !== state.active.id) ui.deck = openRound(state);
  const deck = ui.deck;
  const round = sessionProgress(deck, state, deck.skipped);
  const left = ticketsFor(state, '', 'pending').length;
  const next = round.left.includes(deck.priority) ? deck.priority : round.next;
  const ticket = next ? CASE.get(next) : undefined;
  if (deck.key !== ticket?.issueKey) {
    deck.key = ticket?.issueKey ?? '';
    deck.choice = deck.reason = '';
  }
  saveRound(deck);
  const undo = deck.last && state.corrections.some(c => c.issueKey === deck.last)
    ? `<button class="text-btn" data-act="undo-card"${attr(!!busy,'disabled')}><span aria-hidden="true">↶</span> Undo ${deck.last}</button>` : '';
  const header = coachHeader(round.done.length, round.total, left - round.left.length);
  const idea = lesson(state, deck.dismissed);
  if (idea && !busy) {
    return `<section class="deck">${header}${coachCard(idea, ui.vm.localAvailable)}${undo}</section>`;
  }
  if (!ticket || round.left.every(key => deck.skipped.includes(key))) {
    const counts = sessionSummary(deck, state);
    const summary = round.left.length
      ? `<div class="deck-end"><h1 id="ws-title" tabindex="-1">${plural(round.left.length, 'ticket')} set aside</h1>
          <button class="btn btn-ink" data-act="retry-cards">Review skipped tickets</button>
          ${left > round.left.length ? '<button class="text-btn" data-act="next-session">Start another session</button>' : ''}</div>`
      : sessionEnd(round.done.length, left, counts);
    return `<section class="deck">${header}${summary}${undo}${progressSummary(state, true)}</section>`;
  }
  const key = ticket.issueKey;
  const agent = state.active.answers[key]!;
  const third = TEAMS.find(t => t !== ticket.jira && t !== agent)!;
  const pick = (side: 'agent' | 'jira' | 'other', value: string) => option(side, value, key, deck.choice, !!busy);
  const form = deck.choice ? `<form data-form="quick" data-key="${key}">
    <div><h2 id="why-team" tabindex="-1">Why ${esc(teamName(deck.choice))}?</h2><button class="text-btn" type="button" data-act="unpick">Change team</button></div>
    ${reasonChips(quickReasons(state, key, deck.choice, 2), deck.reason)}
    <label for="quick-reason">Or write your own reason</label>
    <div class="custom-reason">
      <input id="quick-reason" type="text" required maxlength="500" autocomplete="off" value="${esc(deck.reason)}">
      <button class="btn btn-ink" type="submit"${attr(!!busy,'disabled')} aria-disabled="${!!busy || !deck.reason.trim()}">Save</button>
    </div>
    </form>` : '';
  return `<div class="studio"><section class="deck">
    ${header}
    <p class="review-hint" role="status">${undo ? `Saved test: ${esc(deck.last)} goes to ${esc(teamName(state.corrections.find(c => c.issueKey === deck.last)!.team))}. Future versions must match.` : ''}</p>
    ${undo ? '' : '<p class="review-hint">Your AI and Jira disagree. Pick the right team to test future AI updates. Jira stays unchanged.</p>'}
    <article class="swipe-card" data-key="${key}"${!deck.choice && !busy ? ' data-swipe' : ''}>
      <div class="card-id"><a href="#${key}">${icon(ticket.input.issueType === 'Bug' ? 'bug' : 'ticket')}${key}</a>
        <span>${esc(ticket.input.issueType)} / ${day(ticket.cutoff)}</span></div>
      ${evidence(ticket,state.active.skill)}
      ${form || `<div class="question">${agentSketch}<h2>Which team should handle this?</h2></div>
        <div class="pair">${pick('agent',agent)}${pick('jira',ticket.jira)}</div>
        ${pick('other',third)}`}
      <div class="deck-controls">${undo || (deck.choice ? '<span>Choose a reason to save</span>' : '<span>Swipe, tap or use ← →</span>')}
        <button class="text-btn" data-act="skip-card">Skip for now</button></div>
    </article>

    </section>
    ${replayMap(state,key,deck.keys,deck.skipped)}</div>`;
}

function route() {
  const part = pageId(location.hash);
  if (part === 'project' || part === 'home') return part;
  if (!part || part === 'cards') return 'cards';
  if (CASE.has(part)) return 'ticket';
  if (part === 'review' || part === 'history' || part === 'agent') return part;
  return 'inbox';
}

/** Where the page sits: the Jira or sample project, or the recorded Kafka demo. Same slot and style on both sides. */
export function barContext(onProject: boolean, key: string, demo: boolean): string {
  if (onProject) return key ? `<span class="bar-context">${demo ? 'Sample project' : 'Jira project'} <strong>${esc(key)}</strong>${demo ? ' · Jira Cloud app, built on Forge' : ''}</span>` : '';
  return `<span class="bar-context">Recorded demo <strong>Kafka</strong></span>${switchLink(false, key, demo)}`;
}

/** The one link between the project page and the Kafka demo, named after where it leads. */
export function switchLink(onProject: boolean, key: string, demo: boolean): string {
  if (onProject) return '<a class="project-switch" href="#home">Kafka demo&nbsp;<span aria-hidden="true">→</span></a>';
  const label = !key ? 'About Jira integration' : demo ? 'ShopFlow demo' : `Jira project ${esc(key)}`;
  return `<a class="project-switch" href="#project"><span aria-hidden="true">←</span>&nbsp;${label}</a>`;
}

/** Proof links open separately so the in-memory walkthrough stays intact. */
export function projectNav(key: string, demo: boolean): string {
  if (!demo) return switchLink(true, key, demo);
  const proof = (href: string, label: string) => `<a class="project-proof" href="${href}" target="_blank" rel="noopener" aria-describedby="pj-proof-note">${label}</a>`;
  return `<nav class="project-nav" aria-label="Demo">${switchLink(true, key, demo)}${proof('./jira.html', 'See it in Jira')}${proof('./impact.html', 'See replay results')}<span class="visually-hidden" id="pj-proof-note">New tabs keep your decisions here.</span></nav>`;
}

/** Kafka tabs with exactly one current page; Home is a tab so no other tab reads as current on the home page. */
export function kafkaNav(page: string, returnTo: TicketOrigin): string {
  const current = page === 'ticket' ? returnTo : page;
  const tab = (id: TicketOrigin | 'home', label: string) =>
    `<a href="#${id === 'home' ? 'home' : pageSlug(id)}"${current === id ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<nav aria-label="Kafka demo">${tab('home','Home')}${tab('cards','Review')}${tab('inbox','Tickets')}${tab('review','Proposal')}${tab('history','History')}${tab('agent','Agent')}</nav>`;
}

function view(ui: Ui): string {
  const { vm } = ui;
  const g = guide(vm, ui.text);
  const active = vm.state.active;
  const pending = ticketsFor(vm.state, '', 'pending');
  const started = !!(vm.state.corrections.length || vm.state.history.length || vm.examples?.length || ui.text !== (vm.candidate?.skill ?? active.skill));
  const page = !location.hash && !started ? 'home' : route();
  const heading = (title: string, detail: string) => `<header class="page-head">
    <h1 tabindex="-1" id="ws-title">${esc(title)}</h1><p>${esc(detail)}</p></header>`;
  let content = '';
  if (page === 'project') {
    content = '<div id="project-host"></div>';
  } else if (page === 'home') {
    content = homePage(vm.state, started, vm.localAvailable, ui.project.key, import.meta.env.MODE === 'demo');
  } else if (page === 'cards') {
    content = cards(ui);
  } else if (page === 'inbox') {
    content = inbox(ui, pending.length);
  } else if (page === 'ticket') {
    const changes = ui.returnTo === 'review' && vm.candidate && vm.report && vm.candidate.skill === ui.text
      ? movedRows(vm.state, vm.candidate, vm.report) : [];
    const index = changes.findIndex(row => row.issueKey === ui.selected);
    const next = ui.returnTo === 'inbox' ? nextInQueue(vm.state, ui.selected, ui.query, ui.filter)
      : index >= 0 ? changes[index + 1]?.issueKey : undefined;
    const back = 'Back to ' + originNames[ui.returnTo];
    content = `<div class="single ticket-page">
      <a class="back" href="#${pageSlug(ui.returnTo)}">← ${back}</a>
      ${caseSection(ui)}
      <div class="follow-up">
        ${next ? `<a class="btn btn-ink" href="#${next}">Next ticket</a>` : `<a class="btn btn-ink" href="#${pageSlug(ui.returnTo)}">${back}</a>`}
        ${ui.returnTo !== 'review' && vm.state.corrections.some(c => c.issueKey === ui.selected) ? '<a href="#proposal">Check agent changes</a>' : ''}
      </div></div>`;
  } else if (page === 'review') {
    const ready = vm.candidate && ui.text === vm.candidate.skill && !vm.busy;
    content = `<div class="single review-page">${ready ? verdictView(vm) : vm.localAvailable ? heading(g.title, g.next)
        : heading('Compare recorded versions', 'Choose a version to check it against Jira and your saved tests. Custom replays require the local model.')}
      <div id="impact-slot"${attr(!ready, 'hidden')}>${ready ? impactView(vm, ui.impact) : ''}</div>
      ${proposalSection(ui, g)}
      ${ready ? decisionSection(ui, g, decisionGate(vm, ui.text, ui.reason)) : ''}
      </div>`;
  } else if (page === 'history') {
    content = `<div class="single">${heading('Decision history', 'See what changed, when you decided and why.')}
      <a class="btn btn-ink" href="#review-cards">Return to review</a>${historySection(ui)}<a href="#proposal">Review a proposal</a></div>`;
  } else {
    content = `<div class="single">${heading('Kafka routing agent', versionName(active) + ' is active in this browser.')}
      ${progressSummary(vm.state)}
      <section class="sheet stock"><h2>Current instructions</h2><p class="instructions">${esc(active.skill)}</p>
      <a class="btn btn-ink" href="#proposal">Review changes</a></section>
      <div id="agent-tools" data-key="${esc(active.id)}"></div>
      ${memorySection(ui)}
      <section class="settings"><h2>Workspace settings</h2>
      <a href="./lab.html">Open replay lab</a>
      <a href="./licenses/fonts.txt">Font licences</a>
      <p>Reset removes this browser’s corrections, drafts and decisions.</p>
      <button class="btn btn-card" data-act="reset">${ui.confirmReset ? 'Confirm reset' : 'Reset workspace'}</button></section></div>`;
  }
  const demo = import.meta.env.MODE === 'demo';
  const home = page === 'project' ? 'project' : 'home';
  return `<a class="skip-main" href="#main-content" data-act="skip-main">Skip to content</a>
  <header class="bar"><div class="container bar-row">
    <div class="brand-group"><a class="brand" href="#${home}" aria-label="${home === 'project' ? 'Takeover project' : 'Kafka demo home'}"${page === 'project' ? ' aria-current="page"' : ''}>Takeover${penSketch}</a>
      ${barContext(page === 'project', ui.project.key, demo)}
    </div>
    ${page === 'project' ? projectNav(ui.project.key, demo) : kafkaNav(page, ui.returnTo)}
  </div></header>
  <main id="main-content" tabindex="-1" class="container daily ${page === 'cards' ? 'cards-page' : ''}" data-key="${page}">
    <div aria-live="polite">${page === 'project' ? '' : ui.confirmReset ? '<p class="notice">Press Confirm reset within 12 seconds to clear local decisions and drafts.</p>' : ''}${page !== 'project' && vm.notice && !vm.notice.startsWith('Saved. Future proposals') && (page !== 'cards' || vm.notice.startsWith('Storage')) ? `<p class="notice">${esc(vm.notice)}</p>` : ''}</div>
    <div role="alert" tabindex="-1">${page !== 'project' && vm.error ? `<p class="error">${esc(vm.error)}</p>` : ''}</div>
    ${vm.busy && page !== 'review' ? '<a href="#proposal" class="jump">Work in progress · View or stop</a>' : ''}
    ${content}
  </main>`;
}

const inboxKey = 'takeover.inbox.v1';
function restoreInbox(): Pick<Ui, 'query' | 'filter'> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(inboxKey) ?? 'null');
    if (typeof saved?.query === 'string' && ['all', 'pending', 'protected'].includes(saved.filter)) {
      return { query: saved.query, filter: saved.filter };
    }
  } catch { /* Start with the pending queue. */ }
  return { query: '', filter: 'pending' };
}

function inbox(ui: Ui, count: number) {
  try { sessionStorage.setItem(inboxKey, JSON.stringify({ query: ui.query, filter: ui.filter })); }
  catch { /* Filtering still works in memory. */ }
  const { state, candidate } = ui.vm;
  const results = ticketsFor(state, ui.query, ui.filter);
  ui.queue = results.map(c => c.issueKey);
  const tab = (id: InboxFilter, label: string, n: number) =>
    `<button data-act="filter" data-filter="${id}" aria-pressed="${ui.filter === id}">${label} <span>${ui.query ? ticketsFor(state, ui.query, id).length : n}</span></button>`;
  const first = results[0];
  const rows = results.map(c => {
    const saved = state.corrections.find(item => item.issueKey === c.issueKey);
    const differs = state.active.answers[c.issueKey] !== (saved?.team ?? c.jira);
    const status = ui.filter === 'all' && differs
      ? `<span class="queue-diff">Differs from ${saved ? 'your test' : 'Jira'}</span>` : '';
    return `<li data-key="${c.issueKey}"><a href="#${c.issueKey}">
      <span class="ticket-info"><span class="fig">${c.issueKey}${status}</span><strong>${esc(ticketGuide(c.issueKey).plain)}</strong><small>${esc(c.input.summary)}</small></span>
      <span class="routing"><span>Agent</span> ${team(state.active.answers[c.issueKey]!)}</span>
      <span class="routing"><span>${saved ? 'Your choice' : 'Jira'}</span> ${team(saved?.team ?? c.jira)}</span>
      <span class="open-arrow" aria-hidden="true">›</span></a></li>`;
  }).join('');
  const edited = ui.text !== (candidate?.skill ?? state.active.skill);
  const empty = ui.query ? 'No matching tickets.' : ui.filter === 'protected' ? 'Tickets you review will appear here.' : 'You’re all caught up.';
  return `<header class="inbox-head"><div><h1 id="ws-title" tabindex="-1">Tickets</h1>
    <p>${ui.filter === 'pending' ? 'Review the tickets where the agent disagreed with the Jira reviewer.' : ui.filter === 'protected' ? 'Your saved choices guide future changes to the agent.' : 'Search all 49 recorded Kafka tickets and check where the agent would send them.'}</p></div>
    ${first ? `<a class="btn btn-ink" href="#${first.issueKey}">${ui.filter === 'pending' ? 'Review next ticket' : 'Open first ticket'} →</a>` : ''}
  </header>
  <div class="tools">
    <div class="filters" role="group" aria-label="Ticket status">${tab('pending','To review',count)}${tab('protected','Saved tests',state.corrections.length)}${tab('all','All',TOTAL)}</div>
    <input id="ticket-search" type="search" aria-label="Search tickets" placeholder="Search by title, key or team" value="${esc(ui.query)}">
  </div>
  ${edited || state.corrections.length || state.history.length ? `<a class="resume" href="#proposal">${edited ? 'Continue your draft' : candidate ? 'Review the proposed change' : 'Check a new change'} →</a>` : ''}
  <span class="visually-hidden" role="status">${results.length} tickets</span>
  ${first ? `<ul class="queue">${rows}</ul>` : `<div class="zero"><p>${empty}</p><button class="text-btn" data-act="clear">${ui.query && ui.filter !== 'all' ? 'Search all tickets' : 'Show all tickets'}</button></div>`}`;
}

function caseSection(ui: Ui): string {
  const { state, candidate, busy } = ui.vm;
  const c = CASE.get(ui.selected) ?? CASE.get(INCIDENT)!;
  const key = c.issueKey;
  const ref = referenceOf(state, key);
  const activeAnswer = state.active.answers[key] ?? '';
  const proposed = candidate?.skill === ui.text ? candidate.answers[key] : undefined;
  const chosen = ui.team[key] ?? ref.team;
  const why = ui.why[key] ?? '';
  const invalid = ui.missingReason && !why.trim();
  const verdict = (answer: string) => (answer === ref.team ? '<span class="verdict is-ok">matches</span>' : '<span class="verdict is-off">differs</span>');
  const at = new Date(c.cutoff);
  const when = `${day(c.cutoff)}, ${at.toISOString().slice(11, 16)} UTC`;
  return `<section id="case" class="panel" aria-labelledby="case-title">
  <h1 id="case-title" tabindex="-1">${ref.correction ? 'Your routing decision' : 'Review routing'}</h1>
  <article class="ticket stock" data-key="ticket-${key}">
    <p class="ticket-key"><span class="fig">${key}</span>${key === INCIDENT ? ' <span class="tag">Incident</span>' : ''}${ref.correction ? ' <span class="tag tag-yours">Saved test</span>' : ''}</p>
    <h3 class="ticket-title">${esc(ticketGuide(key).plain)}</h3>
    <p class="raw-title">${esc(c.input.summary)}</p>
    <p class="ticket-meta">${esc(c.input.issueType)}, ${esc(c.input.status)}. As Jira knew it on ${when}, when a person chose the team.</p>
    <dl class="answers">
      <div><dt>Jira</dt><dd>${team(c.jira)}</dd></div>
      <div><dt>${esc(versionName(state.active))}, active</dt><dd>${team(activeAnswer)} ${verdict(activeAnswer)}</dd></div>
      ${candidate && proposed !== undefined ? `<div><dt>${esc(versionName(candidate))}, proposed</dt><dd>${team(proposed)} ${verdict(proposed)}</dd></div>` : ''}
    </dl>
  </article>
  ${ref.correction ? `<div class="protected" id="case-status" tabindex="-1"><p><span class="seal seal-ink">Saved test</span> Every proposal must route ${key} to ${team(ref.correction.team)}.</p><blockquote>${esc(ref.correction.reason)}</blockquote>
    <p class="protected-actions">${ui.changing === key ? '' : `<button class="text-btn" type="button" data-act="change" data-key="${key}"${attr(!!busy, 'disabled')}>Change the team</button>`}<button class="text-btn" type="button" data-act="forget" data-key="${key}"${attr(!!busy, 'disabled')}>Remove test</button></p></div>` : ''}
  ${ref.correction && ui.changing !== key ? '' : `<form class="correct" data-form="correct" data-key="${key}" novalidate>
    <fieldset class="choice"><legend>${ref.correction ? 'Change the team' : 'Which team should own it?'}</legend>
      <div class="groove">${TEAMS.map((t) => `<label class="groove-opt"><input type="radio" name="team-${key}" value="${t}"${attr(t === chosen, 'checked')}><span>${esc(teamName(t))}</span></label>`).join('')}</div>
    </fieldset>
    <label class="field"><span class="field-k">Why this team?</span>
      <input id="correction-reason" name="reason" type="text" maxlength="500" required autocomplete="off" value="${esc(why)}" placeholder="What the agent missed" aria-describedby="correction-hint" aria-invalid="${invalid}"></label>
    <p class="hint" id="correction-hint" role="status">${invalid ? 'Enter a reason before saving this test.' : why.trim() ? `Once saved, every proposal must send ${key} to ${esc(teamName(chosen))}.` : 'Required. This helps the agent improve its instructions.'}</p>
    <button class="btn btn-ink" type="submit"${attr(!!busy, 'disabled')}>${ref.correction ? 'Update test' : 'Save as test'}</button>
  </form>`}
</section>`;
}

function memorySection(ui: Ui): string {
  const { corrections } = ui.vm.state;
  const busy = !!ui.vm.busy;
  const list = corrections.length
    ? `<ul class="memory-list">${corrections.map((c) => `<li class="index-card stock" data-key="mem-${c.issueKey}">
        <p class="index-head"><button class="key-link fig" type="button" data-act="select" data-key="${c.issueKey}">${c.issueKey}</button> ${team(c.team)}</p>
        <p class="index-why">${esc(c.reason)}</p>
        <button class="text-btn" type="button" data-act="forget" data-key="${c.issueKey}"${attr(busy, 'disabled')} aria-label="Forget the correction on ${c.issueKey}">Remove test</button></li>`).join('')}</ul>`
    : '<p class="empty">No correction yet. A ticket you correct becomes a test that every future proposal must pass.</p>';
  return `<section id="memory" class="panel" aria-labelledby="memory-title">
  <div class="sec-head"><h2 id="memory-title" tabindex="-1">Saved tests</h2><span class="count fig">${corrections.length}</span></div>
  <p class="sec-note">Your corrections take precedence over Jira in every comparison.</p>
  ${list}
</section>`;
}

function diffList(active: Version, text: string, unfold: boolean): string {
  const rows = sentenceDiff(active.skill, text);
  const changed = rows.some((r) => r.kind !== 'same');
  const same = rows.filter((r) => r.kind === 'same').length;
  // Unchanged sentences fold into one line so the change itself, and its impact, stay on the first screen.
  const fold = changed && !unfold && same > 1;
  let folded = false;
  const items = rows.map((r) => {
    if (r.kind === 'added') return `<li class="d-add"><span class="d-mark" aria-hidden="true">+</span><span><span class="visually-hidden">Added: </span>${esc(r.text)}</span></li>`;
    if (r.kind === 'removed') return `<li class="d-del"><span class="d-mark" aria-hidden="true">&minus;</span><del><span class="visually-hidden">Removed: </span>${esc(r.text)}</del></li>`;
    if (!fold) return `<li class="d-same"><span class="d-mark" aria-hidden="true"></span><span>${esc(r.text)}</span></li>`;
    if (folded) return '';
    folded = true;
    return `<li class="d-fold"><span class="d-mark" aria-hidden="true"></span><button class="text-btn" type="button" data-act="unfold">Show full rule</button></li>`;
  }).join('');
  const refold = changed && unfold && same > 1 ? `<li class="d-fold"><span class="d-mark" aria-hidden="true"></span><button class="text-btn" type="button" data-act="unfold">Show only the changes</button></li>` : '';
  return `<ol class="diff" aria-label="Instructions compared with ${esc(versionName(active))}">${items}${refold}</ol>`;
}

function proposalSection(ui: Ui, g: Guide): string {
  const { state, candidate, busy, localAvailable, progress } = ui.vm;
  const dirty = ui.text !== (candidate?.skill ?? state.active.skill);
  const replayed = !!candidate && ui.text === candidate.skill;
  const title = replayed ? versionName(candidate) : dirty ? (ui.generated && ui.text === ui.lastDraft ? 'Generated proposal' : 'Your edited instructions') : `${versionName(state.active)}, active`;
  const prov = replayed ? provenance(candidate) : dirty ? (ui.generated && ui.text === ui.lastDraft ? `Written in this browser by the local model from your ${state.corrections.length === 1 ? 'correction' : `${state.corrections.length} corrections`}. Not replayed yet.` : 'Edited here. Not replayed yet.') : 'The instructions the agent follows today.';
  const loaded = candidate?.source === 'recorded' ? candidate.id : null;
  const versions = (['A', 'B', 'C'] as const).map((id) => {
    const isActive = state.active.source === 'recorded' && state.active.id === id;
    return `<button class="seg" type="button" data-act="load" data-id="${id}" aria-label="Version ${id}${isActive ? ', active' : ''}" aria-pressed="${loaded === id}" aria-disabled="${isActive || !!busy}">${id}</button>`;
  }).join('');
  const canSuggest = localAvailable && state.corrections.length > 0 && !busy;
  const canReplay = localAvailable && !busy && ui.text.trim().length > 0 && !replayed;
  const busyRow = busy
    ? `<div class="progress" role="status"><div class="progress-text">${busy === 'replay' ? `<span class="fig">${progress}</span> of <span class="fig">${TOTAL}</span> tickets replayed` : 'Writing a proposal'}</div>
        <div class="progress-track" aria-hidden="true"><span class="progress-fill${busy === 'suggest' ? ' is-indeterminate' : ''}" style="transform: scaleX(${busy === 'replay' ? Math.min(1, progress / TOTAL) : 1})"></span></div>
        <button class="btn btn-card" type="button" data-act="stop">Stop</button></div>`
    : '';
  const banner = dirty && !busy && localAvailable
    ? '<p class="banner" id="dirty-banner">Replay this draft to check its impact before activation.</p>'
    : '';
  const unavailable = !localAvailable
    ? `<p class="sec-note">Choose a recorded version to compare it with your active agent. Custom replays require the local model.</p>`
    : state.corrections.length === 0 ? '<p class="sec-note"><a href="#tickets">Review a ticket</a> to generate a proposal from your decisions.</p>' : '';
  const editor = `<div class="editor" id="editor"${attr(!ui.editing, 'hidden')}><label class="visually-hidden" for="skill-text">Instructions</label><textarea id="skill-text" name="skill" rows="9" spellcheck="true"${attr(!!busy, 'readonly')}>${esc(ui.text)}</textarea></div>`;
  return `<section id="proposal" class="sheet stock" aria-labelledby="proposal-title">
  <div class="sheet-head">
    <div class="sheet-id"><h2 id="proposal-title" tabindex="-1">${esc(title)}</h2><p class="prov">${esc(prov)}</p></div>
    <div class="versions"><span class="versions-k" id="versions-k">Recorded</span><div class="seg-group" role="group" aria-labelledby="versions-k">${versions}</div></div>
  </div>
  ${ui.vm.examples?.length ? `<p class="sec-note">Draft based on ${ui.vm.examples.map(esc).join(', ')}.</p>` : ''}
  ${banner}
  ${ui.editing ? '' : diffList(state.active, ui.text, ui.unfold)}
  ${editor}
  <div class="sheet-actions">
    ${!localAvailable ? '' : ui.editing
      ? `<button class="btn btn-card" type="button" data-act="done-edit">Show changes</button>`
      : `<button class="btn btn-card" type="button" data-act="edit"${attr(!!busy, 'disabled')}>Edit text</button>`}
    ${dirty && !busy ? `<button class="text-btn" type="button" data-act="discard">Discard edits</button>` : ''}
    <span class="spacer"></span>
    ${localAvailable ? `<button class="btn btn-card" type="button" data-act="suggest"${attr(!canSuggest, 'disabled')}>Generate from corrections</button>` : ''}
    ${localAvailable && !replayed ? `<button class="btn ${g.step === 'propose' ? 'btn-ink' : 'btn-card'}" type="button" data-act="replay"${attr(!canReplay, 'disabled')}>Replay ${TOTAL} tickets</button>` : ''}
  </div>
  ${busyRow}
  ${unavailable}
</section>`;
}

function behaviourMap(vm: ViewModel): string {
  const { state, candidate, report, busy, progress } = vm;
  const cells = behaviourCells(state, busy === 'replay' ? null : candidate, busy === 'replay' ? null : report);
  const top = cells.map((c) => `<span class="cell ${c.before ? 'is-ok' : 'is-off'}${c.yours ? ' is-yours' : ''}" data-act="select" data-key="${c.issueKey}" title="${c.issueKey}"></span>`).join('');
  const bottom = cells.map((c, i) => {
    if (busy === 'replay') return `<span class="cell ${i < progress ? 'is-run' : 'is-wait'}"></span>`;
    if (c.after === null) return '<span class="cell is-wait"></span>';
    return `<span class="cell ${c.after ? 'is-ok' : 'is-off'}${c.outcome ? ` is-${c.outcome}` : ''}${c.yours ? ' is-yours' : ''}" data-act="select" data-key="${c.issueKey}" title="${c.issueKey}"></span>`;
  }).join('');
  const name = busy === 'replay' ? 'Replaying' : candidate ? versionName(candidate) : 'Proposal';
  const sig = busy === 'replay' ? 'run' : candidate ? `${candidate.id}-${state.active.id}-${state.corrections.map((c) => c.issueKey + c.team).join('')}` : 'none';
  return `<figure class="map" data-key="map-${esc(sig)}">
  <div class="map-rows" aria-hidden="true">
    <span class="map-k">${esc(versionName(state.active))}</span><div class="cells">${top}</div>
    <span class="map-k">${esc(name)}</span><div class="cells cells-after">${bottom}</div>
  </div>
  <figcaption class="legend"><span><i class="swatch is-ok"></i>agrees with the reference</span><span><i class="swatch is-off"></i>differs</span><span><i class="swatch is-fixed"></i>fixed</span><span><i class="swatch is-broken"></i>broken</span><span><i class="swatch is-yours"></i>your test</span></figcaption>
</figure>`;
}

export function impactView(vm: ViewModel, filter: ImpactFilter): string {
  const { state, candidate, report } = vm;
  if (!candidate || !report) return '';
  const changed = movedRows(state, candidate, report);
  const moved = new Map(changed.map(row => [row.issueKey, row]));
  const keys = filter === 'changed' ? [...moved.keys()] : filter === 'saved'
    ? state.corrections.map(c => c.issueKey) : CASES.map(c => c.issueKey);
  const choices = [
    ['changed', 'Changes', changed.length],
    ['saved', 'Saved tests', state.corrections.length],
    ['all', 'All', TOTAL],
  ] as const;
  const buttons = choices.map(([id, label, count]) =>
    `<button type="button" data-act="impact-filter" data-filter="${id}" aria-pressed="${filter === id}">${label} <span>${count}</span></button>`
  ).join('');
  const items = keys.map(key => {
    const row = moved.get(key);
    const ref = referenceOf(state, key);
    const before = state.active.answers[key]!;
    const after = candidate.answers[key]!;
    const result = row ? OUTCOME[row.outcome] : ref.correction ? 'Passes' : after === ref.team ? 'Matches' : 'Differs';
    const path = before === after ? `Both choose ${team(after)}`
      : `${team(before)}<span class="move-arrow" aria-hidden="true"></span><span class="visually-hidden"> to </span>${team(after)}`;
    return `<li class="move is-${row?.outcome ?? 'same'}" data-key="move-${key}">
      <div class="move-id"><button class="key-link fig" type="button" data-act="select" data-key="${key}" aria-label="Open ${key}">${key}</button>
      ${ref.correction ? '<span class="tag tag-yours">Saved test</span>' : ''}<span class="move-sum">${esc(CASE.get(key)?.input.summary ?? '')}</span></div>
      <p class="move-path">${path}<span class="move-ref">Expected ${team(ref.team)}</span></p>
      <p class="result">${result}</p></li>`;
  }).join('');
  const empty = filter === 'saved' ? 'Save a team choice on a ticket to test it here.' : 'Both versions make the same decisions.';
  return `<section id="impact" class="panel impact" aria-labelledby="impact-title">
    <h2 id="impact-title">Ticket comparison</h2>
    <div class="impact-filters" role="group" aria-label="Compare ${esc(versionName(state.active))} with ${esc(versionName(candidate))}">${buttons}</div>
    ${filter === 'all' ? behaviourMap(vm) : ''}
    ${items ? `<ul class="moves" aria-label="Ticket results">${items}</ul>` : `<p class="empty">${empty}</p>`}
  </section>`;
}

function decisionSection(ui: Ui, g: Guide, gate: DecisionGate): string {
  const { state, candidate, report } = ui.vm;
  const name = candidate ? versionName(candidate) : '';
  const reason = ui.reason;
  const summary = report?.conflicts.length
    ? 'Keep the active agent or reject this proposal. Jira stays unchanged.'
    : candidate && report
    ? `Activate ${esc(name)} in this browser only. Jira stays unchanged. Agreement <span class="fig">${report.before}</span> to <span class="fig">${report.after}</span> of ${report.total}${report.lost.length ? `, ${plural(report.lost.length, 'ticket')} broken` : ''}.`
    : `No proposal under review. ${esc(versionName(state.active))} stays active.`;
  // A missing reason is a field hint, not a blocker.
  const block = gate.reasonMissing ? '' : gate.approve;
  const primary = g.step === 'decide' && !gate.approve;
  return `<section id="decision" class="panel decision" aria-labelledby="decision-title">
  <div class="sec-head"><h2 id="decision-title">Decision</h2></div>
  <p class="decision-sum">${summary}</p>
  ${block ? `<p class="blocker${report?.conflicts.length && !ui.vm.busy && candidate && ui.text === candidate.skill ? ' is-hard' : ''}" id="decision-block">${esc(block)}</p>` : ''}
  <div class="field"><label class="field-k" for="decision-reason">Reason ${gate.needsReason ? '<span class="req">required</span>' : '<span class="opt">kept in the history</span>'}</label>
  <textarea id="decision-reason" name="reason" rows="3" placeholder="${gate.needsReason ? 'Why this loss is acceptable' : 'What you checked'}" aria-describedby="${block ? 'decision-block ' : ''}reason-hint" aria-invalid="${ui.missingReason && gate.reasonMissing}"${attr(!candidate, 'disabled')}>${esc(reason)}</textarea>
  <p class="hint" id="reason-hint">${ui.missingReason && gate.reasonMissing ? 'Enter a reason to activate. ' : ''}${gate.needsReason && report ? `Activation breaks ${report.lost.join(', ')}, which the active agent gets right.` : 'Recorded with the decision and the tests it was judged on.'}</p></div>
  <div class="decision-actions">
    <button class="btn ${primary ? 'btn-ink' : 'btn-card'}" type="button" data-act="approve"${gate.reasonMissing ? ' aria-disabled="true" aria-describedby="reason-hint"' : attr(!!gate.approve, 'disabled')}>${candidate ? `Activate ${esc(name)}` : 'Activate'}</button>
    <button class="btn btn-card" type="button" data-act="reject"${attr(!!gate.reject, 'disabled')}>Reject</button>
  </div>
</section>`;
}

function historySection(ui: Ui): string {
  const { history } = ui.vm.state;
  const entries = [...history].reverse().map((d) => {
    const score = d.snapshot;
    const risks = (keys: string[], label: string) => keys.length
      ? `<p>${label} · ${keys.map(k => `<a href="#${esc(k)}">${esc(k)}</a>`).join(', ')}</p>` : '';
    const approved = d.choice === 'approve';
    return `<li class="entry" data-key="h-${esc(d.at)}">
      <p class="entry-head"><time class="fig" datetime="${esc(d.at)}">${esc(stamp(d.at))}</time>${approved ? '<span class="seal">activated</span>' : '<span class="entry-tag">rejected</span>'}</p>
      <p class="entry-what">${approved ? `<strong>${esc(versionName(d.candidate))}</strong> replaced ${esc(versionName({ id: d.from, source: d.from.startsWith('local-') ? 'local' : 'recorded' }))}` : `<strong>${esc(versionName(d.candidate))}</strong> rejected, ${esc(versionName({ id: d.from, source: d.from.startsWith('local-') ? 'local' : 'recorded' }))} kept`}</p>
      <p class="history-score">At decision time · ${score.before}/${score.total} → ${score.after}/${score.total} · ${score.lost.length} broken · ${score.conflicts.length} failed tests</p>
      ${risks(score.lost, 'Broken tickets')}${risks(score.conflicts, 'Failed tests')}
      ${d.reason.trim() ? `<blockquote>${esc(d.reason)}</blockquote>` : ''}
      ${readingSheet(`Read instructions and ${plural(d.corrections.length, 'saved decision')}`, versionName(d.candidate), 'decision-note', `
      <p class="instructions">${esc(d.candidate.skill)}</p>
      ${d.corrections.map(c => `<p><a href="#${c.issueKey}">${c.issueKey}</a> · ${team(c.team)} — ${esc(c.reason)}</p>`).join('')}`)}</li>`;
  }).join('');
  return `<section id="history" class="panel" aria-labelledby="history-title">

  ${history.length ? `<ol class="history-list">${entries}</ol>` : `<p class="empty">No decision yet. ${esc(versionName(ui.vm.state.active))} has been active since this workspace started.</p>`}
</section>`;
}

// ---------- Events ----------

function bind(root: HTMLElement, ui: Ui): void {
  bindSwipe(root);
  window.addEventListener('keydown', event => {
    if (!root.querySelector('.swipe-card[data-swipe]') || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target instanceof Element) || (event.target !== document.body && !event.target.closest('.swipe-card[data-swipe]'))) return;
    if (event.target.closest('input,textarea,select,dialog,.matrix')) return;
    const side = event.key === 'ArrowLeft' ? 'agent' : event.key === 'ArrowRight' ? 'jira' : '';
    if (side) {
      event.preventDefault();
      root.querySelector<HTMLButtonElement>(`[data-side="${side}"]`)?.click();
    }
  });
  root.addEventListener('click', (event) => {
    const el = (event.target as Element).closest<HTMLElement>('[data-act]');
    if (!el || !root.contains(el) || (el as HTMLButtonElement).disabled) return;
    const { vm, act } = ui;
    const key = el.dataset.key ?? '';
    switch (el.dataset.act) {
      case 'skip-main':
        event.preventDefault();
        root.querySelector<HTMLElement>('#main-content')?.focus();
        return;
      case 'quick-reason': {
        const form = el.closest('form');
        if (!form || vm.busy || ui.deck.reason.trim()) return;
        const field = form.querySelector<HTMLInputElement>('#quick-reason')!;
        field.setCustomValidity('');
        field.value = ui.deck.reason = el.dataset.reason!;
        form.requestSubmit();
        return;
      }
      case 'next-session':
        ui.deck.keys = startSession(vm.state, { skipped: ui.deck.skipped }).keys;
        ui.deck.skipped = [];
        ui.deck.priority = ui.deck.last = '';
        return settle(root, ui, '#ws-title');
      case 'continue-session':
      case 'test-pattern': {
        const idea = lesson(vm.state, ui.deck.dismissed);
        if (!idea || vm.busy) return;
        if (el.dataset.act === 'continue-session') {
          ui.deck.dismissed.push(idea.id);
          return settle(root, ui, '#ws-title');
        }
        if (ui.text !== (vm.candidate?.skill ?? vm.state.active.skill) && !window.confirm('Replace your draft with this rule?')) return;
        act({ type: 'pattern', skill: idea.skill, keys: idea.keys });
        if (ui.vm.error) return;
        ui.deck.dismissed.push(idea.id);
        saveRound(ui.deck);
        ui.editing = false;
        location.hash = 'proposal';
        if (vm.localAvailable) act({ type: 'replay', skill: idea.skill });
        return;
      }
      case 'pick-team':
        if (key !== ui.deck.key) return;
        if (ui.deck.choice !== el.dataset.team) ui.deck.reason = '';
        ui.deck.choice = el.dataset.team!;
        ui.focus = '#why-team';
        return paint(root, ui);
      case 'unpick':
        if (ui.deck.reason.trim() && !window.confirm('Change teams and clear your reason?')) return;
        ui.deck.choice = '';
        ui.deck.reason = '';
        return settle(root, ui, '#ws-title');
      case 'skip-card':
        if (ui.deck.reason.trim() && !window.confirm('Skip this ticket and clear your reason?')) return;
        ui.deck.skipped.push(ui.deck.key);
        ui.deck.choice = ui.deck.reason = '';
        ui.deck.priority = '';
        return settle(root, ui, '#ws-title');
      case 'retry-cards':
        ui.deck.skipped = [];
        return settle(root, ui, '#ws-title');
      case 'undo-card': {
        if (ui.deck.reason.trim() && !window.confirm('Undo your last decision and clear this reason?')) return;
        const last = ui.deck.last;
        act({ type: 'forget', issueKey: last });
        if (ui.vm.error) return;
        ui.deck.last = '';
        ui.deck.priority = last;
        return settle(root, ui, '#ws-title');
      }
      case 'read-note':
        if (el.nextElementSibling instanceof HTMLDialogElement) el.nextElementSibling.showModal();
        return;
      case 'close-note':
        el.closest('dialog')?.close();
        return;
      case 'impact-filter': {
        const filter = el.dataset.filter;
        if (filter !== 'changed' && filter !== 'saved' && filter !== 'all') return;
        ui.impact = filter;
        return paint(root, ui);
      }
      case 'select':
        location.hash = key;
        return;
      case 'jump':
        event.preventDefault();
        root.querySelector<HTMLElement>(vm.report?.conflicts.length ? '[data-act="reject"]' : '#decision-reason')?.focus();
        return;
      case 'filter':
        ui.filter = el.dataset.filter as InboxFilter;
        return paint(root, ui);
      case 'clear':
        if (ui.filter === 'all') ui.query = '';
        ui.filter = 'all';
        ui.focus = '#ticket-search';
        return paint(root, ui);
      case 'forget':
        if (!window.confirm('Remove your saved decision for ' + key + '? Future reviews will use Jira’s team.')) return;
        ui.changing = null;
        act({ type: 'forget', issueKey: key });
        return settle(root, ui, route() === 'ticket' ? '#case-title' : '#memory-title');
      case 'change':
        ui.changing = key;
        ui.focus = '#correction-reason';
        return paint(root, ui);
      case 'load':
        if (el.getAttribute('aria-disabled') === 'true') return;
        if (ui.text !== (vm.candidate?.skill ?? vm.state.active.skill) && !window.confirm('Replace your draft with this recording?')) return;
        ui.editing = false;
        act({ type: 'load', id: el.dataset.id as 'A' | 'B' | 'C' });
        return settle(root, ui, '#proposal-title');
      case 'unfold':
        ui.unfold = !ui.unfold;
        return paint(root, ui);
      case 'edit':
        ui.editing = true;
        ui.focus = '#skill-text';
        return paint(root, ui);
      case 'done-edit':
        ui.editing = false;
        ui.focus = '#proposal-title';
        return paint(root, ui);
      case 'discard':
        ui.text = vm.candidate?.skill ?? vm.state.active.skill;
        act({ type: 'discard' });
        ui.editing = false;
        ui.focus = '#proposal-title';
        return paint(root, ui);
      case 'suggest':
        if (ui.text !== (vm.candidate?.skill ?? vm.state.active.skill) && !window.confirm('Replace your draft with a new suggestion?')) return;
        ui.editing = false;
        return act({ type: 'suggest' });
      case 'replay':
        ui.editing = false;
        return act({ type: 'replay', skill: ui.text });
      case 'stop':
        ui.focus = '#proposal-title';
        return act({ type: 'stop' });
      case 'approve':
        // A missing reason keeps the button focusable: pressing it leads to the field that unlocks it.
        if (decisionGate(vm, ui.text, ui.reason).reasonMissing) {
          ui.missingReason = true;
          ui.focus = '#decision-reason';
          return paint(root, ui);
        }
      // falls through
      case 'reject':
        act({ type: el.dataset.act, reason: ui.reason.trim() });
        if (!ui.vm.error) location.hash = 'history';
        return;
      case 'reset':
        if (vm.busy) return;
        clearTimeout(ui.resetTimer);
        if (!ui.confirmReset) {
          ui.confirmReset = true;
          ui.resetTimer = setTimeout(() => { ui.confirmReset = false; paint(root, ui); }, 12000);
          return paint(root, ui);
        }
        ui.confirmReset = false;
        try {
          sessionStorage.removeItem(roundKey);
          sessionStorage.removeItem(inboxKey);
        } catch { /* In-memory only. */ }
        ui.deck = freshDeck();
        ui.selected = INCIDENT;
        ui.query = '';
        ui.filter = 'pending';
        ui.editing = false;
        ui.reason = '';
        ui.text = recordedRouting.skills[1];
        ui.changing = null;
        ui.team = {};
        ui.why = {};
        ui.focus = '#ws-title';
        act({ type: 'reset' });
        if (!ui.vm.error) location.hash = 'review-cards';
        return;
    }
  });

  root.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (el.closest('#project-host')) return;
    if (el.id === 'quick-reason') {
      ui.deck.reason = el.value;
      saveRound(ui.deck);
      const written = !!el.value.trim();
      root.querySelectorAll<HTMLButtonElement>('.coach-chip').forEach(button => button.disabled = written);
      root.querySelector<HTMLButtonElement>('[data-form="quick"] button[type=submit]')!.setAttribute('aria-disabled', String(!written || !!ui.vm.busy));
      el.setCustomValidity('');
      return;
    }
    if (el.id === 'ticket-search') ui.query = el.value;
    else if (el.id === 'skill-text') {
      ui.text = el.value;
      ui.act({ type: 'draft', skill: ui.text });
    }
    else if (el.id === 'decision-reason') ui.reason = el.value;
    else if (el.id === 'correction-reason') ui.why[ui.selected] = el.value;
    else if (el.name.startsWith('team-')) ui.team[ui.selected] = el.value;
    else return;
    paint(root, ui);
  });

  root.addEventListener('submit', (event) => {
    const form = event.target as HTMLFormElement;
    if (form.dataset.form === 'quick') {
      event.preventDefault();
      const { key, choice, reason } = ui.deck;
      if (ui.vm.busy || form.dataset.key !== key || !choice) return;
      if (!reason.trim()) {
        const field = form.querySelector('input')!;
        field.setCustomValidity('Give a reason for your choice.');
        field.reportValidity();
        return;
      }
      ui.act({ type: 'correct', correction: { issueKey: key, team: choice, reason: reason.trim() } });
      if (ui.vm.error) return;
      if (!location.hash) history.replaceState(null, '', '#review-cards');
      ui.deck.last = key;
      ui.deck.priority = '';
      settle(root, ui, '#ws-title');
      window.scrollTo(0, 0);
      return;
    }
    if (form.dataset.form !== 'correct') return;
    event.preventDefault();
    const issueKey = form.dataset.key ?? ui.selected;
    const reason = (ui.why[issueKey] ?? '').trim();
    if (!reason) {
      ui.missingReason = true;
      ui.focus = '#correction-reason';
      return paint(root, ui);
    }
    const chosen = ui.team[issueKey] ?? referenceOf(ui.vm.state, issueKey).team;
    ui.act({ type: 'correct', correction: { issueKey, team: chosen, reason } });
    if (ui.vm.error) return;
    ui.missingReason = false;
    delete ui.why[issueKey];
    delete ui.team[issueKey];
    ui.changing = null;
    settle(root, ui, '#case-status');
  });
}

/** After an action the controller has drawn synchronously: move focus to its result unless it failed. */
function settle(root: HTMLElement, ui: Ui, target: string): void {
  if (!ui.vm.error) ui.focus = target;
  paint(root, ui);
}

// ---------- Patch: update the DOM in place so focus, caret and scroll survive every render ----------

const keyOf = (n: Node) => (n instanceof Element ? n.getAttribute('data-key') ?? n.id : '');

const sameKind = (a: Node, b: Node) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);

/** Walks both child lists; an unmatched new node is inserted, a keyed node found further on is moved, leftovers go. */
function patchChildren(parent: Node, next: Node): void {
  let current = parent.firstChild;
  for (const node of Array.from(next.childNodes)) {
    if (current && sameKind(current, node)) {
      patchNode(current, node);
      current = current.nextSibling;
      continue;
    }
    let ahead = keyOf(node) ? current : null;
    while (ahead && !sameKind(ahead, node)) ahead = ahead.nextSibling;
    if (ahead) {
      parent.insertBefore(ahead, current);
      patchNode(ahead, node);
    } else {
      parent.insertBefore(node, current);
    }
  }
  while (current) {
    const extra = current;
    current = current.nextSibling;
    parent.removeChild(extra);
  }
}

function patchNode(node: Node, next: Node): void {
  if (!(node instanceof Element) || !(next instanceof Element)) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of Array.from(node.attributes)) {
    if (node instanceof HTMLDialogElement && name === 'open') continue;
    if (!next.hasAttribute(name)) node.removeAttribute(name);
  }
  for (const { name, value } of Array.from(next.attributes)) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  if (node instanceof HTMLTextAreaElement) {
    const value = next.textContent ?? '';
    if (node.value !== value) node.value = value;
    return;
  }
  if (node.id === 'agent-tools' || node.id === 'project-host') return;
  patchChildren(node, next);
  if (node instanceof HTMLInputElement) {
    const value = next.getAttribute('value') ?? '';
    if (node.type === 'radio' || node.type === 'checkbox') node.checked = next.hasAttribute('checked');
    else if (node.value !== value) node.value = value;
  } else if (node instanceof HTMLSelectElement) {
    const chosen = next.querySelector('option[selected]')?.getAttribute('value');
    if (chosen && node.value !== chosen) node.value = chosen;
  }
}
