// Takeover decision engine: corrections become protected references, a candidate is judged on the 49 recorded
// Kafka cases against the active version, and only a recorded human approval changes the active version.
// Pure apart from the default decision date. The controller persists the state.
import recordedC from './recorded-c.json' with { type: 'json' };
import { recordedRouting } from './routing-data.ts';
import type { AgentState, Correction, Decision, Report, Version } from './takeover-types.ts';

type RecordedId = 'A' | 'B' | 'C';

const cases = recordedRouting.cases;
const labels: readonly string[] = recordedRouting.labels;
const known = new Set(cases.map((c) => c.issueKey));

export function recordedVersion(id: RecordedId): Version {
  const column = id === 'A' ? 0 : 1;
  const answers = id === 'C' ? { ...recordedC.answers } as Record<string, string>
    : Object.fromEntries(cases.map((c) => [c.issueKey, c.answers[column]]));
  const skill = id === 'C' ? recordedC.skill : recordedRouting.skills[column];
  return { id, skill, source: 'recorded', answers };
}

export const initialState = (): AgentState => ({ active: recordedVersion('A'), corrections: [], history: [] });

/** Throws unless the version answers exactly the 49 cases with one team each; a "recorded" one must be the recording. */
function checkVersion(v: Version): void {
  if (!v.id.trim() || !v.skill.trim()) throw new Error('A version needs an id and instructions.');
  const extra = Object.keys(v.answers).filter((k) => !known.has(k));
  if (extra.length) throw new Error(`Answers for tickets outside the replay: ${extra.join(', ')}.`);
  const missing = cases.filter((c) => !labels.includes(v.answers[c.issueKey] ?? '')).map((c) => c.issueKey);
  if (missing.length) throw new Error(`Incomplete replay: no team for ${missing.join(', ')}.`);
  if (v.source === 'recorded') {
    const id = v.id as RecordedId;
    if (!['A', 'B', 'C'].includes(id) || !sameVersion(v, recordedVersion(id))) throw new Error(`Version ${v.id} is not the recorded one.`);
  }
}

const sameAnswers = (x: Version, y: Version) => cases.every((c) => x.answers[c.issueKey] === y.answers[c.issueKey]);
const sameVersion = (x: Version, y: Version) => x.skill === y.skill && sameAnswers(x, y);

function checkCorrection(c: Correction): void {
  if (!known.has(c.issueKey)) throw new Error(`${c.issueKey} is not one of the replayed tickets.`);
  if (!labels.includes(c.team)) throw new Error(`${c.team} is not a team: ${labels.join(', ')}.`);
  if (!c.reason.trim()) throw new Error(`A correction of ${c.issueKey} needs a reason.`);
}

export function correct(state: AgentState, correction: Correction): AgentState {
  checkCorrection(correction);
  const { issueKey, team, reason } = correction;
  const others = state.corrections.filter((c) => c.issueKey !== issueKey);
  return { ...state, corrections: [...others, { issueKey, team, reason }] };
}

export function forget(state: AgentState, issueKey: string): AgentState {
  return { ...state, corrections: state.corrections.filter((c) => c.issueKey !== issueKey) };
}

function judge(active: Version, corrections: readonly Correction[], candidate: Version): Report {
  checkVersion(candidate);
  const memory = new Map(corrections.map((c) => [c.issueKey, c.team]));
  const reference = (key: string, jira: string) => memory.get(key) ?? jira;
  const before = cases.filter((c) => active.answers[c.issueKey] === reference(c.issueKey, c.jira));
  const after = cases.filter((c) => candidate.answers[c.issueKey] === reference(c.issueKey, c.jira));
  const has = (list: typeof cases, key: string) => list.some((c) => c.issueKey === key);
  return {
    before: before.length,
    after: after.length,
    total: cases.length,
    changed: cases.filter((c) => active.answers[c.issueKey] !== candidate.answers[c.issueKey]).map((c) => c.issueKey),
    gained: after.filter((c) => !has(before, c.issueKey)).map((c) => c.issueKey),
    lost: before.filter((c) => !has(after, c.issueKey)).map((c) => c.issueKey),
    conflicts: corrections.filter((c) => candidate.answers[c.issueKey] !== c.team).map((c) => c.issueKey),
  };
}

export const evaluate = (state: AgentState, candidate: Version): Report => judge(state.active, state.corrections, candidate);

/** Throws when the choice breaks a rule; the same rules re-check every approval on restore. */
function checkChoice(active: Version, corrections: readonly Correction[], candidate: Version, choice: Decision['choice'], reason: string): void {
  const report = judge(active, corrections, candidate);
  if (choice === 'reject') return;
  if (sameVersion(candidate, active)) throw new Error('This version is already active.');
  if (report.conflicts.length) throw new Error(`Contradicts protected references: ${report.conflicts.join(', ')}.`);
  if (report.lost.length && !reason.trim()) throw new Error(`A reason is required to accept the loss of ${report.lost.join(', ')}.`);
}

export function decide(state: AgentState, candidate: Version, choice: Decision['choice'], reason: string, at = new Date().toISOString()): AgentState {
  checkChoice(state.active, state.corrections, candidate, choice, reason);
  const snapshot = judge(state.active, state.corrections, candidate);
  const decision: Decision = { at, from: state.active.id, candidate, choice, reason, corrections: [...state.corrections], snapshot };
  return {
    active: choice === 'approve' ? candidate : state.active,
    corrections: state.corrections,
    history: [...state.history, decision],
  };
}

/** The latest earlier decision on exactly this candidate (same instructions and answers), whatever its outcome. */
export function previousDecision(state: AgentState, candidate: Version): Decision | null {
  return [...state.history].reverse().find((d) => sameVersion(d.candidate, candidate)) ?? null;
}

// Restore: everything is re-validated; nothing stored is trusted, so invalid data grants no privilege.

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isString = (x: unknown): x is string => typeof x === 'string';

function passes(check: () => void): boolean {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}

function asCorrection(x: unknown): Correction | null {
  if (!isRecord(x) || !isString(x.issueKey) || !isString(x.team) || !isString(x.reason)) return null;
  const c = { issueKey: x.issueKey, team: x.team, reason: x.reason };
  return passes(() => checkCorrection(c)) ? c : null;
}

function asVersion(x: unknown): Version | null {
  if (!isRecord(x) || !isString(x.id) || !isString(x.skill) || (x.source !== 'recorded' && x.source !== 'local') || !isRecord(x.answers)) return null;
  if (!Object.values(x.answers).every(isString)) return null;
  const v: Version = { id: x.id, skill: x.skill, source: x.source, answers: { ...x.answers } as Record<string, string> };
  return passes(() => checkVersion(v)) ? v : null;
}

const isDate = (x: unknown): x is string => isString(x) && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString() === x;

/** Each correction kept independently; the last one of a ticket wins, as with `correct`. */
function asCorrections(x: unknown): Correction[] {
  const valid = Array.isArray(x) ? x.map(asCorrection).filter((c): c is Correction => c !== null) : [];
  return valid.filter((c, i) => !valid.slice(i + 1).some((later) => later.issueKey === c.issueKey));
}

export function restoreState(raw: string | null): AgentState {
  let data: unknown;
  if (raw === null || !passes(() => { data = JSON.parse(raw); }) || !isRecord(data)) return initialState();
  // The active version is replayed from the history, never read: it is A, or the last valid human approval.
  let active = recordedVersion('A');
  const history: Decision[] = [];
  for (const entry of Array.isArray(data.history) ? data.history : []) {
    if (!isRecord(entry) || !isDate(entry.at) || entry.from !== active.id || !isString(entry.reason)) break;
    if (entry.choice !== 'approve' && entry.choice !== 'reject') break;
    const candidate = asVersion(entry.candidate);
    if (!candidate || !Array.isArray(entry.corrections)) break;
    const corrections = asCorrections(entry.corrections);
    if (corrections.length !== entry.corrections.length) break;
    const { choice, reason } = entry;
    if (!passes(() => checkChoice(active, corrections, candidate, choice, reason))) break;
    // The snapshot is re-derived from the stored inputs: an old entry without one and a forged one both come out right.
    const snapshot = judge(active, corrections, candidate);
    history.push({ at: entry.at, from: entry.from, candidate, choice: entry.choice, reason: entry.reason, corrections, snapshot });
    if (entry.choice === 'approve') active = candidate;
  }
  return { active, corrections: asCorrections(data.corrections), history };
}
