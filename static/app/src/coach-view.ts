import { teamName } from './teams.ts';
import type { lesson } from './lesson.ts';

// Coach view: the review deck framed as a short teaching session. Pure HTML builders, every value escaped.
// Styles live in coach-view.css; the page imports them (a .css import would break `node --test`).

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const count = (n: number, one: string) => `<span class="fig">${n}</span> ${n === 1 ? one : `${one}s`}`;

/** Replaces the deck header: the promise, progress through this session, and how many disagreements wait after it. */
export function coachHeader(done: number, total: number, remaining: number): string {
  const pips = Array.from({ length: total }, (_, i) => `<span class="${i < done ? 'is-done' : i === done ? 'is-now' : ''}"></span>`).join('');
  return `<header class="coach-head">
    <div class="coach-top"><span class="coach-promise">Review tickets</span>
      <div class="round">
        <span role="status">${done} of ${total} reviewed</span>
        <div class="coach-pips" aria-hidden="true" style="--coach-steps:${Math.max(total, 1)}">${pips}</div>
      </div>
    </div>
    <p class="coach-why">${count(total, 'disagreement')} in this session · ${remaining > 0 ? `<span class="fig">${remaining}</span> more after it` : 'none after it'}</p>
  </header>`;
}

/** Each shortcut saves the displayed reason via the same form as a custom answer. */
export function reasonChips(reasons: readonly string[], written: string): string {
  const chips = reasons.map(r => `<button type="button" class="coach-chip" data-act="quick-reason" data-reason="${esc(r)}"${written.trim() ? ' disabled' : ''}>
    <span>${esc(r)}</span><small>Save and continue</small></button>`).join('');
  return `<div class="coach-chips" role="group" aria-label="Save with a reason">${chips}</div>`;
}

/** The agent speaks up unprompted: it saw a pattern in the human's answers and proposes a rule. */
export function coachCard(idea: NonNullable<ReturnType<typeof lesson>>, local: boolean) {
  const { keys, team, total, term, from, rule } = idea;
  const evidence = keys.length === total ? 'All of them' : `Only the ${keys.length} tickets below`;
  const proof = keys.map((k) => `<li><a class="fig" href="#${esc(k)}">${esc(k)}</a></li>`).join('');
  return `<aside class="coach-card" aria-labelledby="coach-card-title">
    <p class="coach-voice">Suggested update</p>
    <h2 id="coach-card-title" tabindex="-1">Should “${esc(term)}” point to ${esc(teamName(team))}?</h2>
    <p class="coach-evidence">You moved ${total} tickets from ${esc(teamName(from))} to <strong>${esc(teamName(team))}</strong>. ${evidence} mention “${esc(term)}” in the title.</p>
    <ul class="coach-keys">${proof}</ul>
    <figure class="coach-rule"><figcaption>Proposed instruction</figcaption><p>${esc(rule)}</p></figure>
    <p class="coach-evidence">Check the impact on past tickets. Your agent stays unchanged until you approve.</p>
    <div class="coach-actions">
      ${local ? '<button type="button" class="btn btn-ink" data-act="test-pattern">Test this rule on 49 tickets</button>' : '<p>Testing this rule requires the local model. You can compare earlier versions against your saved tests here.</p><a class="btn btn-ink" href="#proposal">Compare recorded versions</a>'}
      <button type="button" class="text-btn" data-act="continue-session">Back to review</button>
    </div>
  </aside>`;
}

/** End of a session: what was taught, and the next step. */
export function sessionEnd(done: number, remaining: number, counts: import('./coaching.ts').SessionSummary): string {
  const next = remaining > 0
    ? `<button type="button" class="btn btn-ink" data-act="next-session">Start the next session</button><a class="text-btn" href="#proposal">Review agent changes</a>`
    : `<a class="btn btn-ink" href="#proposal">Review agent changes</a>`;
  return `<section class="coach-end">
    <h1 id="ws-title" tabindex="-1">${done ? `You saved ${plural(done, 'decision')}` : 'Session finished'}</h1>
    <p>${counts.toJira.length} matched Jira · ${counts.keptAgent.length} kept the agent’s choice · ${counts.other.length} chose another team</p>
    <p>${done ? 'Every proposal must pass your saved tests before you can activate it. ' : ''}${remaining > 0 ? `${count(remaining, 'disagreement')} still to review.` : 'No disagreement left to review.'}</p>
    <div class="coach-actions">${next}</div>
  </section>`;
}
