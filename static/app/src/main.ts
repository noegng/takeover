import './styles.css';
import { runReplay } from './bridge.ts';
import { explainFailure, validateSkills } from './contract.ts';
import { aboutLines, atCapture, day, hookLine, incidentNote, lead, limits, title } from './copy.ts';
import { otherExperiments, summarize, type Experiment } from './experiments.ts';
import { localRunAvailable, runLocal } from './local.ts';
import { sentenceDiff } from './diff.ts';
import { recordedCase, recordedRouting as rec, type RecordedRoutingCase } from './routing-data.ts';
import { classify, compareWithRecorded, replayAll, verdict, type Move, type Report, type RoutedCase } from './routing.ts';

type Target = 'local' | 'forge';
type SkillField = 'skill1' | 'skill2';
const SKILL_FIELDS: readonly SkillField[] = ['skill1', 'skill2'];
const LABELS: Record<SkillField, string> = { skill1: 'Skill A', skill2: 'Skill B' };

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} in index.html`);
  return node as T;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const clock = (): string => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const form = el<HTMLFormElement>('replay-form');
const inputs = { skill1: el<HTMLTextAreaElement>('skill1'), skill2: el<HTMLTextAreaElement>('skill2') };
const summary = el('error-summary');
const live = el('live');
const runButton = el<HTMLButtonElement>('run');
const localButton = el<HTMLButtonElement>('run-local');
const stopButton = el<HTMLButtonElement>('stop');
const billing = el<HTMLInputElement>('billing');
const billingError = el('billing-err');
const resultArea = el('result-area');
const view = { empty: el('empty'), pending: el('pending'), failure: el('failure'), success: el('success-hint') } as const;
const newBoard = el('success');
const progress = el<HTMLProgressElement>('progress');

/** Page-only state: nothing here is written to Jira or to the agent. */
const state = {
  contested: new Set<string>(),
  selected: '',
  newRun: undefined as undefined | { cases: RoutedCase[]; skills: [string, string]; target: Target; at: string },
};

/** Bumped by every submit, stop and edit: a response is shown only if no newer action happened. */
let currentRun = 0;
let running = false;
const announce = (message: string): void => { live.textContent = ''; live.textContent = message; };

// ---------- The edit, as a numbered diff ----------

function renderDiff(target: HTMLElement, a: string, b: string): number {
  const rows = sentenceDiff(a, b);
  target.replaceChildren(...rows.map((row) => {
    const li = make('li', `dl dl--${row.kind}`);
    const sign = row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : '';
    li.append(make('span', 'dl-n', row.b === null ? '' : String(row.b)), make('span', 'dl-sign', sign));
    li.append(row.kind === 'added' ? make('ins', 'dl-t', row.text) : row.kind === 'removed' ? make('del', 'dl-t', row.text) : make('span', 'dl-t', row.text));
    if (row.kind !== 'same') li.prepend(make('span', 'visually-hidden', row.kind === 'added' ? 'Added: ' : 'Removed: '));
    return li;
  }));
  return rows.filter((r) => r.kind !== 'same').length;
}

// ---------- Plates: the ticket at the decision, and at capture ----------

function plates(c: RecordedRoutingCase, size: 'large' | 'small'): HTMLElement {
  const wrap = make('div', `plates plates--${size}`);
  const plate = (kind: string, label: string, value: string): HTMLElement => {
    const node = make('div', `plate-big plate-big--${kind}`);
    node.append(make('span', 'plate-big-k', label), make('span', 'plate-big-v', value));
    return node;
  };
  wrap.append(
    plate('then', `At decision, ${day(c.cutoff)}`, 'Empty'),
    make('span', 'stop-post'),
    plate('now', atCapture(rec), c.today.components.join(', ') || 'Empty'),
  );
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', `Component of ${c.issueKey} at the decision: empty. ${atCapture(rec)}: ${c.today.components.join(', ') || 'empty'}.`);
  return wrap;
}

// ---------- The board: one track per ticket ----------

/** Centre of a team's lane on a drawing `width` wide: three equal columns, like the station signs above them. */
function laneAt(label: string | null, width: number): number | undefined {
  const i = label === null ? -1 : rec.labels.indexOf(label);
  return i < 0 ? undefined : (width * (2 * i + 1)) / (2 * rec.labels.length);
}
const LANE_X = rec.labels.map((l) => laneAt(l, 360)!);
const laneOf = (label: string | null): number | undefined => laneAt(label, 360);

/** The signature: one oblique track joining two horizontals, from Skill A's team to Skill B's, beside the ring of the team Jira chose. */
function track(m: Move, bold: boolean): SVGElement {
  const s = svg('svg', { viewBox: '0 0 360 40', class: `track track--${m.group}${bold ? ' track--bold' : ''}`, 'aria-hidden': 'true', focusable: 'false' });
  for (const x of LANE_X) s.append(svg('line', { x1: x, y1: 4, x2: x, y2: 36, class: 'track-guide' }));
  const ring = laneOf(m.jira);
  if (ring !== undefined) s.append(svg('circle', { cx: ring, cy: 20, r: 14, class: 'track-ring' }));
  const from = laneOf(m.from);
  const to = laneOf(m.to);
  if (from !== undefined && from === to) {
    s.append(svg('rect', { x: from - 4, y: 16, width: 8, height: 8, class: 'track-stay' }));
    return s;
  }
  if (from === undefined || to === undefined) {
    // An answer that is not one of the three teams: no destination to draw.
    if (from !== undefined) s.append(svg('circle', { cx: from, cy: 20, r: 4, class: 'track-start' }));
    return s;
  }
  const dir = Math.sign(to - from);
  const end = to - dir * (m.group === 'regressed' ? 2 : 9);
  // Two horizontals joined by one short oblique: the switch, halfway between the two teams.
  const mid = (from + to) / 2;
  s.append(svg('path', { d: `M ${from} 12 H ${mid - dir * 10} L ${mid + dir * 10} 28 H ${end}`, class: 'track-path' }));
  s.append(svg('circle', { cx: from, cy: 12, r: 4, class: 'track-start' }));
  if (m.group === 'regressed') {
    // A buffer stop: the train ends here, off the team Jira chose.
    s.append(svg('path', { d: `M ${to} 19 V 37 M ${to - dir * 7} 19 H ${to}`, class: 'track-buffer' }));
  } else {
    s.append(svg('path', { d: `M ${to} 28 L ${to - dir * 11} 22 L ${to - dir * 11} 34 Z`, class: 'track-head' }));
  }
  return s;
}

const TAG: Record<Move['group'], (m: Move) => string> = {
  incident: (m) => m.contested ? 'Incident' : m.kind === 'fixed' ? 'Incident fixed' : m.kind === 'both_match' ? 'Incident, unchanged' : m.kind === 'regressed' ? 'Incident broken' : 'Incident still missed',
  regressed: () => 'Regression',
  fixed: () => 'Fixed',
  changed_still_wrong: () => 'Moved, still wrong',
  unreadable: () => 'Not one team',
  unchanged: (m) => m.to === m.jira ? 'Matches' : 'Still differs',
};

function route(m: Move): string {
  const a = m.from ?? 'no single team';
  const b = m.to ?? 'no single team';
  return `${m.from === m.to ? `Stays ${a}` : `${a} → ${b}`}. Jira chose ${m.jira}.`;
}

function row(m: Move, c: RecordedRoutingCase | undefined, bold: boolean, onSelect?: (key: string) => void): HTMLLIElement {
  const li = make('li', `trow trow--${m.group}${bold ? ' trow--bold' : ''}${m.contested ? ' trow--contested' : ''}`);
  const what = make('div', 'trow-what');
  const key = make('span', 'mono trow-key', m.issueKey);
  const title = make('span', 'trow-title', c?.input.summary ?? '');
  if (onSelect) {
    const button = make('button', 'trow-pick');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(bold));
    button.dataset.key = m.issueKey;
    button.append(key, title);
    button.addEventListener('click', () => onSelect(m.issueKey));
    what.append(button);
  } else {
    const label = make('span', 'trow-pick');
    label.append(key, title);
    what.append(label);
  }
  what.append(make('span', 'trow-route', route(m)));
  li.append(what, track(m, bold));
  const tag = make('span', `tag tag--${m.group}`, TAG[m.group](m));
  const side = make('div', 'trow-tag');
  side.append(tag);
  if (m.contested) side.append(make('span', 'tag tag--contested', 'Contested'));
  li.append(side);
  return li;
}

/** Group heading for n tickets, and its subtitle. */
const GROUP_HEAD: Record<Exclude<Move['group'], 'unchanged'>, [(n: number) => string, string]> = {
  incident: [() => 'The incident', 'The ticket the line was written for'],
  regressed: [(n) => `${n} ${n === 1 ? 'regression' : 'regressions'}`, 'Skill A agreed with Jira here; Skill B does not'],
  fixed: [(n) => `${n} also fixed`, 'Moved to the team Jira chose'],
  changed_still_wrong: [(n) => `${n} moved, still wrong`, 'Another team, still not the one Jira chose'],
  unreadable: [(n) => `${n} not read as one team`, 'An answer is not exactly one team, so this is not counted as unchanged'],
};

function lanesHead(): HTMLElement {
  const head = make('div', 'lanes-head');
  head.setAttribute('aria-hidden', 'true');
  const names = make('div', 'lanes-names');
  for (const label of rec.labels) names.append(make('span', 'station', label));
  head.append(make('span', 'lanes-legend', 'Skill A, then Skill B; the ring is the team Jira chose'), names);
  return head;
}

function board(target: HTMLElement, report: Report, selected: string, onSelect?: (key: string) => void): void {
  const parts: HTMLElement[] = [lanesHead()];
  for (const group of ['incident', 'regressed', 'fixed', 'changed_still_wrong', 'unreadable'] as const) {
    const moves = report.moves.filter((m) => m.group === group);
    if (!moves.length) continue;
    const section = make('section', `tgroup tgroup--${group}`);
    const [name, sub] = GROUP_HEAD[group];
    const h = make('h4', 'tgroup-h', name(moves.length));
    h.append(' ', make('small', '', sub));
    const list = make('ul', 'tlist');
    list.append(...moves.map((m) => row(m, recordedCase(m.issueKey), m.issueKey === selected, onSelect)));
    section.append(h, list);
    parts.push(section);
  }
  const still = report.moves.filter((m) => m.group === 'unchanged');
  const details = make('details', 'tgroup tgroup--unchanged');
  const sum = make('summary', 'tgroup-h', `${report.counts.unchanged} unchanged`);
  sum.append(' ', make('small', '', `${report.counts.unchangedMatch} match Jira, ${report.counts.unchangedMiss} do not`));
  const list = make('ul', 'tlist');
  list.append(...still.map((m) => row(m, recordedCase(m.issueKey), m.issueKey === selected, onSelect)));
  details.append(sum, list);
  if (still.some((m) => m.issueKey === selected)) details.open = true;
  parts.push(details);
  target.replaceChildren(...parts);
}


// ---------- The first screen: the title, the figures and two routes drawn large ----------

const BIG_X = rec.labels.map((l) => laneAt(l, 600)!);
const bigLane = (label: string | null): number | undefined => laneAt(label, 600);

/** One route across the three teams: Skill A's departure, the switch, Skill B's arrival, and Jira's platform ringed. */
function bigRoute(m: Move): SVGElement {
  const s = svg('svg', { viewBox: '0 0 600 92', class: `route route--${m.group}`, 'aria-hidden': 'true', focusable: 'false' });
  for (const x of BIG_X) s.append(svg('line', { x1: x, y1: 2, x2: x, y2: 90, class: 'route-guide' }));
  const ring = bigLane(m.jira);
  if (ring !== undefined) s.append(svg('circle', { cx: ring, cy: 46, r: 38, class: 'route-ring' }));
  const from = bigLane(m.from);
  const to = bigLane(m.to);
  if (from === undefined || to === undefined || from === to) {
    if (from !== undefined) s.append(svg('circle', { cx: from, cy: 46, r: 9, class: 'route-start' }));
    return s;
  }
  const dir = Math.sign(to - from);
  const mid = (from + to) / 2;
  const regressed = m.kind === 'regressed';
  const end = to - dir * (regressed ? 4 : 20);
  const d = `M ${from} 24 H ${mid - dir * 30} L ${mid + dir * 30} 68 H ${end}`;
  s.append(svg('path', { d, class: 'route-bed' }), svg('path', { d, class: 'route-rail' }));
  s.append(svg('circle', { cx: from, cy: 24, r: 9, class: 'route-start' }));
  if (regressed) {
    // The buffer stop: the ticket ends here, away from the platform Jira chose.
    s.append(svg('path', { d: `M ${to} 50 V 86 M ${to - dir * 16} 50 H ${to + dir * 2}`, class: 'route-buffer' }));
  } else {
    s.append(svg('path', { d: `M ${to + dir * 4} 68 L ${to - dir * 24} 55 L ${to - dir * 24} 81 Z`, class: 'route-head' }));
  }
  return s;
}

const HERO_TAG: Partial<Record<Move['group'], string>> = { regressed: 'Broken by the line', fixed: 'Also fixed' };
const INCIDENT_STATE: Record<Move['kind'], string> = { fixed: 'fixed', regressed: 'broken', both_match: 'unchanged', both_miss: 'still missed', changed_still_wrong: 'moved, still missed' };

function renderHero(report: Report, changed: number): void {
  const row = summarize(report);
  el('top').textContent = title(changed, row);
  const [a, b] = row.matches;
  const fig = (cls: string, value: string, label: string): HTMLElement => {
    const wrap = make('div', `fig ${cls}`);
    wrap.append(make('dt', 'fig-k', label), make('dd', 'fig-v', value));
    return wrap;
  };
  el('figs').replaceChildren(
    fig('fig--a', `${a}/${row.tickets}`, 'Skill A matched Jira'),
    fig('fig--b', `${b}/${row.tickets}`, 'Skill B, with the line'),
    fig('fig--broken', String(row.broken), row.broken === 1 ? 'ticket it broke' : 'tickets it broke'),
  );
  // The incident, then the first ticket the line broke (or, failing that, the first other fix).
  const shown = [report.incident, report.moves.find((m) => m.group === 'regressed') ?? report.moves.find((m) => m.group === 'fixed')]
    .filter((m): m is Move => Boolean(m));
  el('routes').replaceChildren(...shown.map((m) => {
    const li = make('li', `rt rt--${m.group}${m.kind === 'regressed' ? ' rt--broken' : ''}`);
    const head = make('p', 'rt-head');
    const tag = m.contested ? 'Contested' : m.group === 'incident' ? `The incident, ${INCIDENT_STATE[m.kind]}` : HERO_TAG[m.group] ?? TAG[m.group](m);
    head.append(make('span', 'mono rt-key', m.issueKey), ' ', make('span', `rt-tag rt-tag--${m.kind}`, tag));
    li.append(head, make('p', 'rt-title', recordedCase(m.issueKey)?.input.summary ?? ''), bigRoute(m), make('p', 'rt-route', route(m)));
    return li;
  }));
}

function renderProjects(kafka: Report): void {
  const rows: Experiment[] = [
    { project: 'Kafka', site: 'issues.apache.org', incident: rec.incident, recordedOn: rec.recordedOn, ...summarize(kafka) },
    ...otherExperiments,
  ];
  el('xp-rows').replaceChildren(...rows.map((e) => {
    const tr = make('tr', e.project === 'Kafka' ? 'xp--here' : '');
    const th = make('th');
    th.scope = 'row';
    th.append(make('span', 'xp-name', e.project), ' ', make('span', 'xp-site', e.site));
    const num = (v: string, cls = ''): HTMLElement => make('td', `num ${cls}`.trim(), v);
    const inc = make('td', e.incidentFixed ? 'xp-inc xp-inc--fixed' : 'xp-inc xp-inc--missed');
    inc.append(make('span', 'mono', e.incident), ' ', e.incidentFixed ? 'fixed' : 'still missed');
    tr.append(th, num(String(e.tickets)), num(String(e.matches[0])), num(String(e.matches[1])), num(String(e.fixed)), num(String(e.broken), e.broken ? 'xp-broken' : ''), inc);
    return tr;
  }));
  el('projects-note').textContent = `One line added per project after reading its incident, the same ${rec.model} run locally, recorded ${day(rec.recordedOn)} and ${day(otherExperiments[0]!.recordedOn)}. Each time, the line broke at least one ticket Skill A had routed like Jira.`;
}

// ---------- Recorded run ----------

const recordedReport = (): Report => classify(rec.cases, rec.labels, rec.incident, state.contested);

/** Text with every ticket key kept on one line: a heading must not break KAFKA- from 21244. */
function withKeys(text: string): (string | HTMLElement)[] {
  return text.split(/([A-Z][A-Z0-9]+-\d+)/).map((part, i) => i % 2 ? make('span', 'nobr', part) : part);
}

function renderVerdict(target: HTMLElement, v: { headline: string[] }): void {
  target.replaceChildren(...v.headline.flatMap((line, i) => {
    const span = make('span', `verdict-line${i ? ' verdict-line--side' : ''}`);
    span.append(...withKeys(line));
    return [...(i ? [' '] : []), span];
  }));
}

/** Says which references are set aside, next to the verdict and above the run buttons, with one way to count them all again. */
function renderSetAside(setAside: string | null): void {
  el('recorded-aside').hidden = !setAside;
  el('recorded-aside-text').textContent = setAside ?? '';
  el('form-aside').hidden = !setAside;
  el('form-aside-text').textContent = setAside ? `${setAside} A new run leaves ${state.contested.size === 1 ? 'it' : 'them'} out of the score too.` : '';
}

function renderRecorded(): void {
  const report = recordedReport();
  const v = verdict(report);
  renderVerdict(el('result-h'), v);
  el('recorded-score').textContent = v.score;
  renderSetAside(v.setAside);
  renderHero(report, changedLines);
  renderProjects(report);
  board(el('recorded-board'), report, state.selected, select);
  renderDetail(report);
}

function renderDetail(report: Report): void {
  const m = report.moves.find((x) => x.issueKey === state.selected);
  const c = recordedCase(state.selected);
  const target = el('detail');
  if (!m || !c) { target.replaceChildren(); return; }
  const head = make('h3', 'detail-h');
  head.append(make('span', 'mono', c.issueKey), ' ', make('span', `tag tag--${m.group}`, TAG[m.group](m)));
  const dl = make('dl', 'facts');
  const fact = (term: string, value: string, cls = ''): void => {
    const wrap = make('div', cls);
    wrap.append(make('dt', '', term), make('dd', '', value));
    dl.append(wrap);
  };
  fact(`Jira chose, ${day(c.cutoff)}`, m.jira, 'fact--jira');
  fact('Skill A', m.from ?? `“${c.answers[0].trim()}”`, m.from === m.jira ? 'fact--match' : '');
  fact('Skill B', m.to ?? `“${c.answers[1].trim()}”`, m.to === m.jira ? 'fact--match' : m.from !== m.to ? 'fact--moved' : '');
  const contest = make('label', 'check check--light');
  const box = make('input');
  box.type = 'checkbox';
  box.checked = state.contested.has(c.issueKey);
  box.addEventListener('change', () => {
    if (box.checked) state.contested.add(c.issueKey); else state.contested.delete(c.issueKey);
    renderAll();
    announce(box.checked ? `${c.issueKey} set aside from the score, in this page only.` : `${c.issueKey} counted again.`);
    el<HTMLInputElement>('contest-box').focus();
  });
  box.id = 'contest-box';
  contest.append(box, make('span', '', `Contest Jira's choice for ${c.issueKey}. Sets it aside from the score, in this page only.`));
  target.replaceChildren(head, make('p', 'detail-title', c.input.summary), dl, plates(c, 'small'), contest);
}

function select(key: string): void {
  state.selected = key;
  renderAll();
  // The board was rebuilt: put focus back on the same ticket so the next Tab continues from it.
  el('recorded-board').querySelector<HTMLButtonElement>(`button[data-key="${key}"]`)?.focus({ preventScroll: true });
  announce(`${key} selected. Its detail and the contest box follow the board.`);
  if (window.matchMedia('(max-width: 60rem)').matches) el('detail').scrollIntoView({ block: 'nearest' });
}

// ---------- New run ----------

function renderNewRun(): void {
  const run = state.newRun;
  newBoard.hidden = !run;
  if (!run) return;
  const report = classify(run.cases, rec.labels, rec.incident, state.contested);
  const v = verdict(report);
  const chip = el('result-chip');
  chip.replaceChildren(make('span', 'plate-k', 'New run'), ' ', make('span', 'plate-v', `${run.target === 'local' ? 'local model, free' : 'Forge, billed'}, at ${run.at}`));
  renderVerdict(el('new-result-h'), v);
  el('new-score').textContent = v.score;
  el('new-compare').replaceChildren(...compareWithRecorded(run.cases, run.skills, rec).map((line) => make('li', '', line)));
  const first = report.moves.find((m) => m.group === 'regressed') ?? report.incident;
  board(el('new-board'), report, first?.issueKey ?? '');
  el('ran1').textContent = run.skills[0];
  el('ran2').textContent = run.skills[1];
}

function renderAll(): void {
  renderRecorded();
  renderNewRun();
}

// ---------- Form ----------

function show(name: keyof typeof view): void {
  for (const [key, node] of Object.entries(view)) node.hidden = key !== name;
  resultArea.setAttribute('aria-busy', String(name === 'pending'));
}

function setRunning(value: boolean): void {
  running = value;
  for (const button of [runButton, localButton]) button.setAttribute('aria-disabled', String(value));
  stopButton.hidden = !value;
}

function setFieldError(field: SkillField, message: string | undefined): void {
  const node = el(`${field}-err`);
  node.hidden = !message;
  node.textContent = message ?? '';
  if (message) inputs[field].setAttribute('aria-invalid', 'true');
  else inputs[field].removeAttribute('aria-invalid');
}

function setBillingError(message: string | undefined): void {
  billingError.hidden = !message;
  billingError.textContent = message ?? '';
  if (message) billing.setAttribute('aria-invalid', 'true');
  else billing.removeAttribute('aria-invalid');
}

function clearErrors(): void {
  SKILL_FIELDS.forEach((f) => setFieldError(f, undefined));
  summary.hidden = true;
  summary.replaceChildren();
}

function showErrors(errors: Partial<Record<SkillField, string>>): void {
  const failing = SKILL_FIELDS.filter((f) => errors[f]);
  SKILL_FIELDS.forEach((f) => setFieldError(f, errors[f]));
  if (errors.skill1) inputs.skill1.closest('details')?.setAttribute('open', '');
  const title = make('h3', '', failing.length === 1 ? 'One field needs attention' : `${failing.length} fields need attention`);
  const list = make('ul');
  for (const field of failing) {
    const link = make('a', '', `${LABELS[field]}: ${errors[field]}`);
    link.href = `#${field}`;
    link.addEventListener('click', (event) => { event.preventDefault(); inputs[field].focus(); });
    const item = make('li');
    item.append(link);
    list.append(item);
  }
  summary.replaceChildren(title, list);
  summary.hidden = false;
  summary.focus();
}

/** Drops the new run (and any call in flight) because it no longer matches the form. */
function clearResults(message?: string): void {
  const hadContent = running || Boolean(state.newRun) || !view.failure.hidden;
  currentRun += 1;
  setRunning(false);
  state.newRun = undefined;
  renderNewRun();
  show('empty');
  if (message && hadContent) announce(message);
}

async function onSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (running) return;
  const target: Target = (event.submitter as HTMLButtonElement | null)?.value === 'local' && localRunAvailable ? 'local' : 'forge';
  const validation = validateSkills(inputs.skill1.value, inputs.skill2.value, [LABELS.skill1, LABELS.skill2]);
  clearResults();
  if (!validation.ok) {
    showErrors(validation.errors);
    announce('The replay was not run. Fix the marked fields.');
    return;
  }
  clearErrors();
  // No paid call without an explicit, current acknowledgement.
  if (target === 'forge' && !billing.checked) {
    setBillingError('Tick this box to run on Jira, or use the local model.');
    billing.focus();
    announce('The replay was not run. Running on Jira needs the billing box ticked.');
    return;
  }
  setBillingError(undefined);
  const run = currentRun;
  const total = rec.cases.length;
  setRunning(true);
  show('pending');
  progress.max = total;
  progress.value = 0;
  const where = target === 'local' ? 'the local model' : 'Jira';
  el('pending-text').textContent = `Replaying ${total} tickets on ${where}, both skills on each.`;
  announce(`Running the replay on ${where}.`);

  const skills = validation.skills;
  const outcome = await replayAll(rec.cases, skills, target === 'local' ? runLocal : runReplay, {
    isCurrent: () => run === currentRun,
    onProgress: (done) => {
      progress.value = done;
      el('pending-text').textContent = `Ticket ${done} of ${total} replayed on ${where}.`;
    },
  });
  if (outcome.status === 'stale') return; // stopped or edited meanwhile
  setRunning(false);
  if (outcome.status === 'failed') {
    const message = explainFailure(outcome.message);
    el('failure-msg').textContent = `Stopped at ${outcome.issueKey}, after ${outcome.done} of ${total} tickets. ${message}`;
    show('failure');
    announce(`The replay stopped. ${message}`);
    el('new-h').focus();
    return;
  }
  state.newRun = {
    cases: rec.cases.map((c) => ({ issueKey: c.issueKey, jira: c.jira, answers: outcome.answers[c.issueKey] ?? ['', ''] })),
    skills,
    target,
    at: clock(),
  };
  renderNewRun();
  show('success');
  announce(`Replay finished. ${el('new-result-h').textContent ?? ''}`);
  el('new-result-h').focus();
}

function restoreRecordedSkills(): void {
  [inputs.skill1.value, inputs.skill2.value] = rec.skills;
  renderDiff(el('live-diff'), inputs.skill1.value, inputs.skill2.value);
}

form.addEventListener('submit', (event) => void onSubmit(event));
form.addEventListener('input', (event) => {
  const field = (event.target as HTMLElement).id as SkillField;
  if (SKILL_FIELDS.includes(field)) setFieldError(field, undefined);
  if (!SKILL_FIELDS.some((f) => inputs[f].hasAttribute('aria-invalid'))) { summary.hidden = true; summary.replaceChildren(); }
  renderDiff(el('live-diff'), inputs.skill1.value, inputs.skill2.value);
  clearResults('Skills changed. The previous new run was cleared.');
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-recount]')) {
  button.addEventListener('click', () => {
    const count = state.contested.size;
    state.contested.clear();
    renderAll();
    announce(`${count === 1 ? 'The contested reference is' : `All ${count} contested references are`} counted again.`);
    // The bar is now hidden: hand focus to what comes next in its area.
    const next = el(button.dataset.recount ?? 'result-h');
    (next.hidden ? runButton : next).focus();
  });
}
billing.addEventListener('change', () => { if (billing.checked) setBillingError(undefined); });
stopButton.addEventListener('click', () => {
  clearResults();
  announce('Stopped. Calls already sent may still finish; their answers will not be shown.');
  (localRunAvailable ? localButton : runButton).focus();
});
el('starter').addEventListener('click', () => {
  restoreRecordedSkills();
  clearErrors();
  clearResults('Recorded skills restored. The previous new run was cleared.');
  inputs.skill2.focus();
});
const rewrite = (): void => {
  form.scrollIntoView({ block: 'start' });
  inputs.skill2.focus({ preventScroll: true });
  // Put the caret at the end of the added sentence, where a rewrite starts.
  const line = sentenceDiff(rec.skills[0], inputs.skill2.value).find((r) => r.kind === 'added');
  const at = line ? inputs.skill2.value.indexOf(line.text) + line.text.length : inputs.skill2.value.length;
  inputs.skill2.setSelectionRange(at, at);
};
for (const button of [el('rewrite'), ...document.querySelectorAll<HTMLButtonElement>('[data-rewrite]')]) button.addEventListener('click', rewrite);
el('keep').addEventListener('click', () => {
  const kept = el('keep').getAttribute('aria-pressed') !== 'true';
  el('keep').setAttribute('aria-pressed', String(kept));
  el('call-status').textContent = kept
    ? `Skill B marked as kept at ${clock()}, in this page only. Nothing was written to Jira or to your agent.`
    : 'Skill B no longer marked as kept.';
});

// ---------- First render ----------

function renderHook(): void {
  const incident = recordedCase(rec.incident);
  if (!incident) throw new Error(`routing-run.json: incident ${rec.incident} is not a case`);
  const changed = renderDiff(el('skill-diff'), rec.skills[0], rec.skills[1]);
  el('panel-line').replaceChildren(...sentenceDiff(rec.skills[0], rec.skills[1]).filter((r) => r.kind !== 'same').map((r) => {
    const line = make('span', `pl pl--${r.kind}`);
    line.append(make('span', 'pl-sign', r.kind === 'added' ? '+' : '−'), make('span', 'visually-hidden', r.kind === 'added' ? 'Added: ' : 'Removed: '), r.kind === 'added' ? make('ins', '', r.text) : make('del', '', r.text));
    return line;
  }));
  el('stations').replaceChildren(...rec.labels.map((label) => make('span', 'station-sign', label)));
  el('lead').textContent = lead(rec);
  el('diff-note').textContent = changed === 1 ? 'Skill B is Skill A plus one line' : `Skill B changes ${changed} lines of Skill A`;
  el('incident-key').textContent = incident.issueKey;
  el('incident-title').textContent = incident.input.summary;
  const [a, b] = incident.answers.map((x) => x.trim());
  el('incident-said').replaceChildren('Skill A sent it to ', make('strong', '', a ?? ''), '. A person chose ', make('strong', '', incident.jira), `. With the line, Skill B says `, make('strong', '', b ?? ''), '.');
  el('hook-incident').replaceChildren(...withKeys(hookLine(incident, rec.labels)));
  el('incident-plates').replaceWith(plates(incident, 'large'));
  el('incident-note').textContent = incidentNote(incident, rec);
  el('limits').textContent = limits(rec);
  [el('about-source').textContent, el('about-run').textContent] = aboutLines(rec);
  el('recorded-chip').replaceChildren(make('span', 'plate-k', `Recorded ${day(rec.recordedOn)}`), ' ', make('span', 'plate-v', `${rec.model}, local, not re-run here`));
  el('recorded-note').textContent = `${rec.runtime}, ${rec.settings}. ${rec.repeats}`;
  el('case-count').textContent = String(rec.cases.length);
  el('billing-text').textContent = `Running on Jira calls the Forge model twice per ticket, ${rec.cases.length * 2} calls in all, billed to the app developer. The app refuses them unless its developer has allowed billed runs on this installation.`;
}

const changedLines = sentenceDiff(rec.skills[0], rec.skills[1]).filter((r) => r.kind !== 'same').length;
const firstRegression = classify(rec.cases, rec.labels, rec.incident).moves.find((m) => m.group === 'regressed');
state.selected = firstRegression?.issueKey ?? rec.incident;
localButton.hidden = !localRunAvailable;
el('mode').hidden = !localRunAvailable;
if (localRunAvailable) runButton.textContent = 'Run on Jira (billed, needs Forge)';
renderHook();
restoreRecordedSkills();
renderAll();
show('empty');
