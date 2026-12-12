import { teamName } from './teams.ts';
import { previousDecision } from './decision.ts';
import { ticketGuide } from './ticket-guide.ts';
// The verdict on a replayed proposal, read first on #proposal: what the change does, the proof, the limits, one example.
// Pure: draws the controller's ViewModel; `jump` reuses the workspace handler that focuses the decision.
import { recordedCase } from './routing-data.ts';
import type { Report, ViewModel } from './takeover-types.ts';
import { versionName } from './version-name.ts';

export type VerdictKind = 'blocked' | 'risk' | 'better' | 'same';

export function verdictKind(report: Report): VerdictKind {
  if (report.conflicts.length) return 'blocked';
  if (report.lost.length) return 'risk';
  if (report.after > report.before) return 'better';
  return 'same';
}

/** Tickets counted twice: a failed test that is also a broken ticket (the active version agreed with the reference). */
export const overlap = (r: Report): string[] => r.conflicts.filter((k) => r.lost.includes(k));

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const team = (t: string) => `<span class="team">${esc(teamName(t) || 'none')}</span>`;

function headline(kind: VerdictKind, name: string, r: Report): string {
  const fixed = plural(r.gained.length, 'ticket');
  switch (kind) {
    case 'blocked': return `${name} fails ${r.conflicts.length === 1 ? 'one' : r.conflicts.length} of your tests`;
    case 'risk': return r.after > r.before
      ? `${name} is better overall but breaks ${plural(r.lost.length, 'ticket')}`
      : `${name} breaks ${plural(r.lost.length, 'ticket')}`;
    case 'better': return `${name} fixes ${fixed} and breaks none`;
    case 'same': return r.changed.length ? `${name} moves decisions but fixes nothing` : `${name} changes no decision`;
  }
}

/** One ticket that shows the risk; a fix when there is no risk; none when nothing moves. */
function example(vm: ViewModel, r: Report) {
  const { state, candidate } = vm;
  const key = r.conflicts[0] ?? r.lost[0] ?? r.gained[0];
  if (!candidate || !key) return null;
  const correction = state.corrections.find((c) => c.issueKey === key);
  const ticket = recordedCase(key);
  return {
    key,
    risk: !r.gained.includes(key) || r.conflicts.includes(key),
    test: !!correction,
    summary: ticket ? ticketGuide(key).plain : '',
    reference: correction?.team ?? ticket?.jira ?? '',
    before: state.active.answers[key] ?? '',
    after: candidate.answers[key] ?? '',
  };
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));

/** The earlier decision on this very candidate, with its snapshot, and a way to the full history. */
function earlier(vm: ViewModel, r: Report, to: string): string {
  const d = vm.candidate ? previousDecision(vm.state, vm.candidate) : null;
  if (!d) return '';
  const s = d.snapshot;
  const when = new Date(d.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const verb = d.choice === 'approve' ? 'approved' : 'rejected';
  const fromName = versionName({ id: d.from, source: d.from.startsWith('local-') ? 'local' : 'recorded' });
  const facts = `${s.before} to ${s.after} of ${s.total} against ${esc(fromName)}, ${plural(s.lost.length, 'ticket')} broken, ${plural(s.conflicts.length, 'test')} failed`;
  const moved = s.before !== r.before || s.after !== r.after || !sameKeys(s.lost, r.lost) || !sameKeys(s.conflicts, r.conflicts);
  const reason = d.reason.trim() ? ` Reason: “${esc(d.reason.trim())}”.` : '';
  const update = moved ? ' The scores above differ now because your saved tests or the active version changed.' : '';
  return `<p class="verdict-earlier"><span class="verdict-example-k">Earlier decision</span>
    You ${verb} ${esc(to)} on ${esc(when)}: ${facts}.${reason}${update}
    <a href="#history">See the history</a></p>`;
}

export function verdictView(vm: ViewModel): string {
  const { state, candidate, report: r } = vm;
  if (!candidate || !r) return '';
  const kind = verdictKind(r);
  const from = versionName(state.active);
  const to = versionName(candidate);
  const delta = r.after - r.before;
  const tests = state.corrections.length;
  const held = tests - r.conflicts.length;
  const examples = vm.examples ?? [];
  const beyond = (keys: string[]) => keys.filter((k) => !examples.includes(k)).length;
  const ex = example(vm, r);
  const both = overlap(r);

  const sharedLoss = both.length ? `, ${both.length} of them also ${both.length === 1 ? 'a failed test' : 'failed tests'}` : '';
  const facts = [
    `<div class="verdict-fact"><dt>Overall</dt><dd><span class="fig ${delta > 0 ? 'is-up' : delta < 0 ? 'is-down' : ''}">${delta > 0 ? '+' : delta < 0 ? '−' : ''}${Math.abs(delta)}</span> net, ${r.gained.length} fixed, ${r.lost.length} broken${sharedLoss}</dd></div>`,
    `<div class="verdict-fact"><dt>Your tests</dt><dd>${tests ? `<span class="fig ${r.conflicts.length ? 'is-down' : 'is-up'}">${held}/${tests}</span> hold` : 'None saved yet'}</dd></div>`,
    examples.length
      ? `<div class="verdict-fact"><dt>Beyond your ${plural(examples.length, 'example')}</dt><dd><span class="fig">${beyond(r.gained)}</span> fixed, <span class="fig">${beyond(r.lost)}</span> broken</dd></div>`
      : '',
  ].join('');

  const exampleRow = ex
    ? `<p class="verdict-example${ex.risk ? ' is-risk' : ' is-fix'}"><span class="verdict-example-k">${ex.risk ? (ex.test ? 'Failed test' : 'Example risk') : 'Example fix'}</span>
      <a class="fig" href="#${esc(ex.key)}">${esc(ex.key)}</a> <span class="verdict-example-sum">${esc(ex.summary)}</span>
      <span class="verdict-example-path">${ex.before === ex.after ? `Both versions choose ${team(ex.before)}.` : `${esc(from)} chose ${team(ex.before)}. ${esc(to)} chooses ${team(ex.after)}.`} ${ex.test ? 'You' : 'The Jira reviewer'} chose ${team(ex.reference)}.</span></p>`
    : '';

  const overlapRow = both.length
    ? `<p class="verdict-overlap"><span class="verdict-example-k">Same ticket in both groups</span>
      ${both.map((k) => `<a class="fig" href="#${esc(k)}">${esc(k)}</a>`).join(', ')} ${both.length === 1 ? 'is both a failed test and a broken ticket' : 'are both failed tests and broken tickets'}. The active version matched your choice. The proposed version disagrees.</p>`
    : '';

  const overrides = state.corrections.filter(c => recordedCase(c.issueKey)?.jira !== c.team);
  const scope = state.corrections.length ? `Jira with ${plural(state.corrections.length,'saved decision')}` : 'Jira';
  return `<header class="verdict is-${kind}" aria-labelledby="ws-title">
  <div class="verdict-main">
    <h1 id="ws-title" tabindex="-1">${esc(headline(kind, to, r))}</h1>
    <p class="verdict-lead">${candidate.source === 'recorded' ? 'Recorded results' : 'Local replay'} on ${r.total} Kafka tickets. ${candidate.source === 'recorded' ? 'This version predates your choices. ' : ''}Scored against ${scope}. ${overrides.length ? `Changed references: ${overrides.map(c => esc(c.issueKey)).join(', ')}. ` : ''}${r.conflicts.length ? 'Activation is blocked until every saved test passes.' : ''}</p>
  </div>
  <p class="verdict-compare" aria-label="Agreement with the reference: ${esc(from)} ${r.before} of ${r.total}, ${esc(to)} ${r.after} of ${r.total}">
    <span class="verdict-side"><span class="verdict-name">${esc(from)}</span><span class="fig verdict-fig">${r.before}<small>/${r.total}</small></span></span>
    <span class="verdict-arrow" aria-hidden="true"></span>
    <span class="verdict-side is-after ${delta > 0 ? 'score-up' : delta < 0 ? 'score-down' : 'score-even'}"><span class="verdict-name">${esc(to)}</span><span class="fig verdict-fig">${r.after}<small>/${r.total}</small></span></span>
  </p>
  <dl class="verdict-facts">${facts}</dl>
  ${exampleRow}
  ${overlapRow}
  ${earlier(vm, r, to)}
  <div class="verdict-foot">
    <p class="verdict-limits">Limits: ${r.total} recorded tickets only. The reference is the team chosen in Jira, or your correction, and it can be wrong.</p>
    <a class="btn btn-ink" href="#proposal" data-act="jump">Go to decision</a>
  </div>
</header>`;
}
