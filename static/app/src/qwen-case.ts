// The local Qwen replay (V11), shown first on the public home: three recorded prompts, five tests exported from SHOP.
// One source for the page and `scripts/replay-qwen.mjs`: the files in fixtures/qwen-v11, read through this module.
// Model answers and prompts come from the run (spikes/local-agent-v11/out). Titles are fictitious. The expected
// components are rebuilt from its report (prompt A matched all five). No export file, log or secret is copied.
// Verdicts are computed here as `check-routing --shared` does (every exported test protected); the script checks both agree.
import prompts from '../fixtures/qwen-v11/prompts.json' with { type: 'json' };
import shared from '../fixtures/qwen-v11/takeover-tests.json' with { type: 'json' };
import active from '../fixtures/qwen-v11/active.json' with { type: 'json' };
import candidateB from '../fixtures/qwen-v11/candidate-B.json' with { type: 'json' };
import candidateC from '../fixtures/qwen-v11/candidate-C.json' with { type: 'json' };
import tickets from '../fixtures/qwen-v11/tickets.json' with { type: 'json' };
import { classify, type Move } from './routing.ts';

type Prediction = { key: string; team: string };
type Candidate = 'B' | 'C';
export interface QwenRun {
  prompts: { A: string; B: string; C: string };
  tests: readonly { key: string; expected: string }[];
  active: readonly Prediction[];
  candidates: Record<Candidate, readonly Prediction[]>;
  titles: readonly { key: string; title: string }[];
}
export interface Comparison {
  prompt: Candidate;
  verdict: 'PASS' | 'BLOCKED';
  score: { total: number; matches: [number, number] };
  regressions: string[];
  failedTests: string[];
  changed: string[];
}
export interface Row { key: string; expected: string; answers: Record<'A' | Candidate, string> }

export const recordedQwen: QwenRun = {
  prompts, tests: shared.tests, active, candidates: { B: candidateB, C: candidateC }, titles: tickets,
};
const RECORDED_ON = '14 Dec 2026';
const MODEL = 'Qwen2.5-7B';
const CANDIDATES: readonly Candidate[] = ['B', 'C'];

function answer(rows: readonly Prediction[], key: string): string {
  const row = rows.find((r) => r.key === key);
  if (!row) throw Error(`Missing prediction for ${key}.`);
  return row.team;
}

/** Rows in export order, and each candidate against prompt A with every test protected. */
export function qwenCase(run: QwenRun = recordedQwen): { rows: Row[]; comparisons: Comparison[] } {
  const rows = run.tests.map(({ key, expected }): Row => ({
    key, expected, answers: { A: answer(run.active, key), B: answer(run.candidates.B, key), C: answer(run.candidates.C, key) },
  }));
  const comparisons = CANDIDATES.map((prompt): Comparison => {
    const cases = rows.map((r) => ({ issueKey: r.key, jira: r.expected, answers: [r.answers.A, r.answers[prompt]] as const }));
    const labels = [...new Set(cases.flatMap((c) => [c.jira, ...c.answers]))];
    const { moves, score } = classify(cases, labels, '');
    const keys = (keep: (m: Move) => boolean) => moves.filter(keep).map((m) => m.issueKey);
    const regressions = keys((m) => m.kind === 'regressed');
    const failedTests = keys((m) => m.to !== m.jira);
    return {
      prompt, verdict: regressions.length || failedTests.length ? 'BLOCKED' : 'PASS',
      score, regressions, failedTests, changed: keys((m) => m.from !== m.to),
    };
  });
  return { rows, comparisons };
}

/** The sentences a prompt adds to the base prompt, in order. */
export function addedSentences(base: string, prompt: string): string[] {
  const split = (s: string) => s.split(/(?<=\.)\s+/);
  const known = new Set(split(base));
  return split(prompt).filter((s) => !known.has(s));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const key = (k: string) => `<span class="project-kafka-key">${esc(k)}</span>`;
const list = (items: readonly string[]) => items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The card, or '' if the recording ever stopped blocking every candidate prompt. */
export function qwenCaseView(run: QwenRun = recordedQwen): string {
  const { rows, comparisons } = qwenCase(run);
  if (!comparisons.every((c) => c.verdict === 'BLOCKED' && c.regressions.length)) return '';
  const broken = [...new Set(comparisons.flatMap((c) => c.regressions))];
  const names = list(comparisons.map((c) => c.prompt));
  const [base] = comparisons[0]!.score.matches;
  const total = comparisons[0]!.score.total;
  const figures = [`<div><dt>Prompt A</dt><dd>${base}/${total}</dd></div>`, ...comparisons.map((c) => {
    const delta = c.score.matches[1] - c.score.matches[0];
    return `<div><dt>Prompt ${c.prompt}</dt><dd>${c.score.matches[1]}/${total}${delta ? ` <span class="project-qwen-delta">${delta > 0 ? '+' : '−'}${Math.abs(delta)}</span>` : ''}</dd></div>`;
  })].join('');
  const cell = (team: string, expected: string) => team === expected
    ? '<td>match</td>'
    : `<td class="project-qwen-miss">${esc(team)}<span class="visually-hidden"> (fails)</span></td>`;
  const body = rows.map((r) => `<tr${broken.includes(r.key) ? ' class="is-regressed"' : ''}><th scope="row">${esc(r.key)}</th><td>${esc(r.expected)}</td>${cell(r.answers.A, r.expected)}${cell(r.answers.B, r.expected)}${cell(r.answers.C, r.expected)}</tr>`).join('');
  const moved = broken.map((k) => {
    const row = rows.find((r) => r.key === k)!;
    const title = run.titles.find((t) => t.key === k)?.title;
    const to = [...new Set(comparisons.map((c) => row.answers[c.prompt]))];
    return `${key(k)}${title ? `, “${esc(title)}”,` : ''} moves from ${esc(row.expected)} to ${esc(list(to))}.`;
  }).join(' ');
  const adds = comparisons.map((c) => `<li>Prompt ${c.prompt} adds: “${esc(addedSentences(run.prompts.A, run.prompts[c.prompt]).join(' '))}”</li>`).join('');
  return `<aside class="project-qwen" aria-labelledby="pj-qwen-title">
      <p class="project-kafka-label">Local CLI · ${MODEL} · ${RECORDED_ON}</p>
      <h2 id="pj-qwen-title">Prompts ${names.replace(/ /g, '\u00a0')} break ${broken.map(key).join(', ')}</h2>
      <dl class="project-qwen-figures">${figures}</dl>
      <p>Both payment prompt edits misroute a shipping confirmation. One shared test blocks both.</p>
      <details class="project-qwen-detail" id="pj-qwen-inspect">
        <summary>Inspect regression</summary>
        <div class="project-qwen-body">
        <p>${moved}</p>
        <div class="project-qwen-scroll" role="region" aria-label="Recorded answers" tabindex="0">
          <table class="project-qwen-table">
            <thead><tr><th scope="col">Ticket</th><th scope="col">Test</th><th scope="col">A</th><th scope="col">B</th><th scope="col">C</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        <ul>${adds}</ul>
        <p>${MODEL} answered on a laptop; <code>check-routing --shared</code> compared each prompt with A. The ${total} tests pair Jira ticket keys with expected components. Titles are fictitious. Re-check the recorded answers with <code>node scripts/replay-qwen.mjs</code>.</p>
        </div>
      </details>
    </aside>`;
}
