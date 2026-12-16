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

type Display = { review?: boolean; prompt?: Candidate; ticket?: string };

export function qwenCaseView(run: QwenRun = recordedQwen, view: Display = {}): string {
  const { rows, comparisons } = qwenCase(run);
  if (!comparisons.every(c => c.verdict === 'BLOCKED' && c.regressions.length)) return '';
  const prompt = view.prompt ?? 'B';
  const { score, regressions } = comparisons.find(c => c.prompt === prompt)!;
  const selected = view.review && view.ticket ? view.ticket : regressions[0];
  const row = rows.find(r => r.key === selected)!;
  const title = (key: string) => esc(run.titles.find(t => t.key === key)?.title ?? key);
  const result = (r: Row) => r.answers[prompt] === r.expected
    ? '<span class="qr-match">Passed</span>' : '<span class="qr-fail">Failed</span>';
  const [before, after] = score.matches;
  const scores = `<div class="qr-score" aria-live="polite" aria-atomic="true">
    <span>Prompt ${prompt} blocked</span>
    <strong><span class="visually-hidden">Tests passed, A versus ${prompt}: </span>${before}/${score.total} → <b>${after}/${score.total}</b></strong>
  </div>`;
  const switcher = `<div class="qr-switch" role="group" aria-label="Compare prompt A with">
    ${comparisons.map(c => `<button type="button" data-act="qwen-prompt" data-key="${c.prompt}" aria-pressed="${prompt === c.prompt}">Prompt ${c.prompt}</button>`).join('')}
  </div>`;
  const ticket = `<div class="qr-line"><span class="qr-id">${esc(row.key)}</span>${result(row)}</div>
    <h2>${title(row.key)}</h2>
    <div class="qr-routing">
      <div>Shared test<strong>${esc(row.expected)}</strong></div>
      <span aria-hidden="true">→</span>
      <div>Prompt ${prompt}<strong class="${row.expected === row.answers[prompt] ? '' : 'qr-wrong'}">${esc(row.answers[prompt])}</strong></div>
    </div>`;
  const incident = () => `<div class="qr-hero">
    <div>
      <h1 id="ws-title" tabindex="-1">You changed your AI agent’s instructions to fix payments.<br>Why did it suddenly <span>break shipping?</span></h1>
      <p>Two different prompts made the same mistake. A shared test caught both in a replay.</p>
      <div class="qr-actions"><button type="button" id="pj-qwen-inspect" data-act="qwen-inspect">Inspect regression</button>Recorded Qwen replay</div>
    </div>
    <div class="qr-paper">${ticket}<div class="qr-line">${switcher}${scores}</div></div>
  </div>`;
  const review = () => `<div class="qr-line qr-heading">
      <div><h1 id="ws-title" tabindex="-1">One prompt edit. One broken test.</h1>
      <p>Compare the two edits. Both produced the same five predictions.</p></div>
      <div class="qr-controls">${switcher}${scores}</div>
    </div>
    <div class="qr-board">
      <div class="qr-list" role="group" aria-label="Select a recorded ticket">
        <div aria-hidden="true"><span>Ticket</span><span>Ticket summary</span><span>Result</span></div>
        ${rows.map(r => `<button type="button" data-act="qwen-ticket" data-key="${esc(r.key)}" aria-pressed="${r === row}">
          <span class="qr-id">${esc(r.key)}</span><span>${title(r.key)}</span>${result(r)}</button>`).join('')}
      </div>
      <div class="qr-detail">${ticket}
        <div class="qr-edit" aria-live="polite">
          <strong>Prompt ${prompt} adds</strong>
          <p>“${esc(addedSentences(run.prompts.A, run.prompts[prompt]).join(' '))}”</p>
        </div>
        <details><summary>How this replay ran</summary>
          <p>Prompt A predicted ${esc(row.answers.A)} for ${esc(row.key)}.</p>
          <p>Local CLI · ${MODEL} · ${RECORDED_ON}. The titles are fictitious. Recheck the recorded answers with <code>node scripts/replay-qwen.mjs</code>.</p>
        </details>
      </div>
    </div>
    <button type="button" data-act="qwen-back">← Back to incident</button>`;
  return `<aside class="project-qwen" aria-labelledby="ws-title">${view.review ? review() : incident()}</aside>`;
}

export function wireReplay(root: HTMLElement, signal: AbortSignal): void {
  const view: Display = {};
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-act]');
    if (!button) return;
    const { act, key } = button.dataset;
    if (act === 'qwen-prompt' && (key === 'B' || key === 'C')) view.prompt = key;
    else if (act === 'qwen-ticket' && key) view.ticket = key;
    else if (act === 'qwen-inspect' || act === 'qwen-back') {
      view.review = act === 'qwen-inspect';
      delete view.ticket;
    } else return;
    const expanded = root.querySelector('details')?.open;
    root.innerHTML = qwenCaseView(recordedQwen, view);
    const details = root.querySelector('details');
    if (details && expanded) details.open = true;
    const focus = key ? `[data-act="${act}"][aria-pressed="true"]` : view.review ? '#ws-title' : '#pj-qwen-inspect';
    root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    if (!key) root.scrollIntoView({ block: 'nearest' });
  }, { signal });
}
