import { owners } from './teams.ts';
import { recordedRouting, type RecordedRoutingCase } from './routing-data.ts';
import { ticketGuide } from './ticket-guide.ts';
import { ticketsFor } from './inbox.ts';
import { versionName } from './version-name.ts';
import type { AgentState } from './takeover-types.ts';

const escape = (s: string) => s.replace(/[&<>"']/g, ch => ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : `&#${ch.charCodeAt(0)};`);
const paths = {
  agent: 'M12 3v4M5 8h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM9 13v2m6-2v2',
  jira: 'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM4 21a8 7 0 0 1 16 0',
  bug: 'M8 7h8a2 2 0 0 1 2 2v6a6 6 0 0 1-12 0V9a2 2 0 0 1 2-2ZM9 7V5a3 3 0 0 1 6 0v2M3 9l3 2m12 0 3-2M3 14h3m12 0h3M3 20l4-3m10 0 4 3M12 14v7',
  ticket:'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4ZM15 8v1m0 3v1m0 3v1',
  lock:'M6 10h12v11H6zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  arrow:'M4 12h16m-6-6 6 6-6 6',
  check:'M5 12l5 5 9-10',
};
export function icon(name: keyof typeof paths) {
  return `<svg aria-hidden="true" class="glyph" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

export function readingSheet(label: string, title: string, kind: string, body: string) {
  return `<button type="button" class="read-note" data-act="read-note" aria-haspopup="dialog">${escape(label)}</button>
    <dialog class="reading-sheet ${kind}" aria-label="${escape(title)}">
      <div class="sheet-heading"><h2>${escape(title)}</h2><button type="button" class="text-btn" data-act="close-note" autofocus>Close</button></div>
      ${body}
    </dialog>`;
}

export function evidence(ticket: RecordedRoutingCase, skill: string) {
  const { clue, plain, question } = ticketGuide(ticket.issueKey);
  const title = ticket.input.summary;
  const at = title.indexOf(clue);
  const quote = escape(title.slice(0,at)) + '<mark>' + escape(clue) + '</mark>' + escape(title.slice(at + clue.length));
  return `<h1 id="ws-title" tabindex="-1">${escape(plain)}</h1>
    ${readingSheet('Read Jira details', ticket.issueKey, 'context', `
      <div class="source"><strong>Original Jira title</strong><p>${quote}</p></div>
      <p class="ownership"><span>Worth checking</span>${escape(question)}</p>
      <h3>Agent input</h3>
        <p>${escape(ticket.input.issueType)}, ${escape(ticket.input.status)} at ${escape(ticket.cutoff)}. The agent received the original title, type and status. The highlight is a reading aid.</p>
        <strong>Active instructions</strong><p>${escape(skill)}</p>
      <a class="paper-link" href="#${ticket.issueKey}">Open full ticket</a>
    `)}`;
}

export function option(side: 'agent' | 'jira' | 'other', value: string, key: string, choice: string, busy: boolean) {
  const [name, scope] = owners[value]!;
  const label = side === 'other' ? 'Another team' : side === 'agent' ? 'AI choice' : 'Jira choice';
  return `<button data-act="pick-team" data-key="${key}" data-side="${side}" data-team="${escape(value)}"
    aria-pressed="${choice === value}"${busy ? ' disabled' : ''}>
    <span>${side === 'other' ? '' : icon(side)}${label}${side === 'other' ? '' : icon('arrow')}</span>
    <strong>${name}</strong>${side === 'other' ? '' : `<small>${scope}</small>`}</button>`;
}

export function replayMap(state: AgentState, current: string, keys: readonly string[] = [], skipped: readonly string[] = []) {
  const saved = new Set(state.corrections.map(c => c.issueKey));
  const counts = { saved:0, pending:0, match:0 };
  const cells = recordedRouting.cases.map(({issueKey:key,jira,input}) => {
    const status = saved.has(key) ? 'saved' : state.active.answers[key] === jira ? 'match' : 'pending';
    counts[status]++;
    const title = escape(key + ' — ' + input.summary);
    return `<a href="#${key}" data-cell="${status}" aria-label="${key}, ${status}" title="${title}"${current === key ? ' aria-current="true"' : ''}>${status === 'saved' ? icon('check') : ''}</a>`;
  });
  function sessionStatus(key: string) {
    if (saved.has(key)) return 'Saved test';
    if (current === key) return 'In review';
    return skipped.includes(key) ? 'Skipped' : 'Pending';
  }
  const rows = keys.map(key => {
    const status = sessionStatus(key);
    return `<li><a href="#${key}"${current === key ? ' aria-current="true"' : ''}><span class="fig">${key}</span><small>${status}</small>
      <span class="session-title">${escape(ticketGuide(key).plain)}</span></a></li>`;
  });
  return `<aside class="ledger"><h2>This session</h2>
    <ol class="session-list">${rows.join('')}</ol>
    ${readingSheet(`View all ${cells.length} tickets`, 'Ticket map', 'all-tickets', `
    <button type="button" class="skip-map" data-act="close-note">Skip ticket map</button>
    <div class="matrix">${cells.join('')}</div>
    <dl>${([['match','Agreed'],['pending','To review'],['saved','Saved tests']] as const).map(([k,label]) =>
      `<div><dt><i class="swatch-${k}"></i>${label}</dt><dd>${counts[k]}</dd></div>`).join('')}</dl>`)}
    ${marginNote(state)}</aside>`;
}

export function marginNote(state: AgentState) {
  const count = state.corrections.length;
  const message = count
    ? `${count} saved test${count === 1 ? '' : 's'}. New rules must pass ${count === 1 ? 'it' : 'them all'}.`
    : 'Your first test starts with one saved choice.';
  return `<aside class="margin-note"><p>${message}</p>
    <a href="#proposal">Compare versions ${icon('arrow')}</a></aside>`;
}

export const penSketch = `<svg class="pen-sketch" aria-hidden="true" viewBox="0 0 124 48" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round">
  <path d="M5 38q12-9 22-4t16-2q2-4-10 1T7 44"/>
  <g transform="rotate(-17 77 19)"><path fill="var(--taste-accent)" d="M47 13h60v14H47z"/>
  <path d="M48 20h57" opacity=".45"/><path fill="var(--taste-ground)" d="M48 13 32 20l16 7Z"/>
  <path fill="currentColor" d="m32 20 5-2v4z"/><path d="M102 13v14"/>
  <path fill="var(--taste-desk)" d="M107 13h7q4 0 4 4v6q0 4-4 4h-7Z"/></g></svg>`;

export const agentSketch = `<svg class="agent-sketch" aria-hidden="true" viewBox="0 0 126 86" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
  <g transform="rotate(-6 58 45)"><path d="M55 27V14"/><circle cx="55" cy="10" r="5" fill="var(--taste-accent)"/>
  <path d="M17 41q-12-2-10 10t11 8m78-21q13-5 12 7t-11 9" fill="var(--taste-lilac)"/>
  <path d="M17 40q0-13 14-13l53-2q13 0 13 13v22q0 12-14 12l-53 2q-14 0-13-14Z" fill="var(--taste-mint)"/>
  <path d="M37 44v7m39-9v7" stroke-width="6"/><path d="M48 57q9 9 18-1"/>
  <path d="m100 22 6-10m1 16 11-4M29 17l-5-6"/></g></svg>`;

const recordedDay = new Date(recordedRouting.recordedOn).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const total = recordedRouting.cases.length;
const regressions = recordedRouting.cases.filter(c => c.answers[0] === c.jira && c.answers[1] !== c.jira);
const matched = (i: number) => recordedRouting.cases.filter(c => c.answers[i] === c.jira).length;

/** Where the Kafka home leads back to: the ShopFlow demo (public build), the Jira project (Forge), or the integration page. */
function shopflowBridge(key: string, demo: boolean) {
  const label = !key ? 'About Jira integration' : demo ? 'Open the ShopFlow demo' : `Open Jira project ${escape(key)}`;
  return `<p class="welcome-bridge">In ShopFlow, a saved decision blocks a routing rule. Here it blocks a new version of an AI router, recorded on real Kafka tickets. <a class="paper-link" href="#project">${label}</a></p>`;
}

/** Tests saved on this page stay in the browser; ShopFlow keeps its own in tab memory and Forge stores each Jira project's. */
function testsKept(key: string, demo: boolean) {
  const elsewhere = !key ? 'In Jira, Forge stores each project’s tests.'
    : demo ? 'ShopFlow tests live in the memory of its tab. In Jira, Forge stores each project’s tests.'
    : `Forge stores the tests of Jira project ${escape(key)} for that project.`;
  return `Tests you save here stay in this browser. ${elsewhere} They are not used here.`;
}

/** Version A's recorded disagreements never change; what is left to review moves with saved tests and the active version. */
function toReview(state: AgentState, pending: number) {
  const initial = `<strong>${total - matched(0)} of ${total}</strong> past tickets: the AI (Version A) and the person who routed them disagree.`;
  const saved = state.corrections.length;
  const switched = state.active.source !== 'recorded' || state.active.id !== 'A';
  if (!saved && !switched) return initial;
  const after = saved ? ` after ${saved} saved test${saved === 1 ? '' : 's'}` : '';
  const active = switched ? ` with ${escape(versionName(state.active))} active` : '';
  return `${initial} ${pending || 'None'} left to review${after}${active}.`;
}

/** First Kafka page: the incident and the added line, the bridge to ShopFlow, then what is recorded, left and kept apart. */
export function homePage(state: AgentState, started: boolean, local: boolean, key = '', demo = false) {
  const pending = ticketsFor(state, '', 'pending').length;
  const action = !pending ? 'Compare versions' : started ? 'Resume review' : 'Start reviewing';
  const progress = pending ? `${pending} of ${total} tickets to review` : 'All disagreements reviewed';
  const scores = `on ${recordedDay} with ${recordedRouting.model}, Version A matched ${matched(0)}/${total} Jira decisions and Version B ${matched(1)}/${total}`;
  const results = local
    ? `Versions A, B and C are recorded, not re-run: ${scores}. A version you write here is replayed by the local model on this computer.`
    : `Versions A, B and C are recorded, not re-run: ${scores}. Compare the recorded versions here; no AI runs on this page.`;
  const broken = regressions.map(c => escape(c.issueKey)).join(', ');
  return `<section class="welcome">
    <div class="welcome-copy">
      <h1 id="ws-title" tabindex="-1">Which decisions would <em>change?</em></h1>
      <p class="lead">Version B adds one line to Version A to fix the incident ${escape(recordedRouting.incident)}. It matches more Jira decisions${broken ? `, yet breaks ${broken}, a ticket Version A routed like the person who triaged it` : ''}.</p>
      ${shopflowBridge(key, demo)}
      <dl class="welcome-facts">
        <div><dt>To review</dt><dd>${toReview(state, pending)}</dd></div>
        <div><dt>Recorded answers</dt><dd>${results}</dd></div>
        <div><dt>Your tests</dt><dd>${testsKept(key, demo)}</dd></div>
      </dl>
      <div class="welcome-start"><a class="btn btn-ink" href="#${pending ? 'review-cards' : 'proposal'}">${action} ${icon('arrow')}</a><span>${progress}</span></div>
    </div>
    <aside class="sample" aria-label="Example from Kafka">
      <div class="sample-label">${agentSketch} A real example</div>
      <div class="sample-paper">
        <span class="fig">KAFKA-21298 · Bug</span>
        <h2>${escape(ticketGuide('KAFKA-21298').plain)}</h2>
        <dl><div><dt>AI, Version A</dt><dd>Group Coordinator</dd></div><div><dt>Jira reviewer</dt><dd>Streams</dd></div></dl>
        <p>If you choose Streams, a future version that picks Group Coordinator for this ticket will be blocked.</p>
      </div>
      <p class="sample-note">You decide. Jira stays unchanged.</p>
    </aside>
  </section>`;
}
