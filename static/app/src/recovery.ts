// What one tab keeps apart from the shared decisions, so a reload, a stop, a failed replay or another tab's save
// never costs the reviewer their text or a complete replay. Kept per tab (sessionStorage): it grants nothing, every
// result is re-checked by the decision engine and compared with the latest decisions before it can be decided.
import { evaluate } from './decision.ts';
import { recordedRouting } from './routing-data.ts';
import type { AgentState, Version } from './takeover-types.ts';

const TOTAL = recordedRouting.cases.length;

/** running: the page went away mid-replay if it is still read as running on load (then: interrupted). */
export type ReplayOutcome = 'running' | 'stopped' | 'failed' | 'interrupted' | 'conflict';

export interface Recovery {
  /** The last replay started in this tab and how it ended, when it did not end saved. */
  replay: { skill: string; checkpoint?: string; done: number; outcome: ReplayOutcome; message: string } | null;
  /** Edited instructions that are not in the shared workspace. */
  draft: string | null;
  /** A complete replay kept apart: the last one before a stop, failure or reload, or one another tab's save refused. */
  result: Version | null;
}

export type RecoveryStep = 'sync' | 'resume' | 'review' | 'restore-draft' | 'dismiss';

export interface RecoveryView {
  title: string;
  summary: string;
  kept: string[];
  lost: string[];
  steps: { step: RecoveryStep; label: string }[];
}

export const emptyRecovery = (): Recovery => ({ replay: null, draft: null, result: null });

const isString = (x: unknown): x is string => typeof x === 'string';
const OUTCOMES: readonly string[] = ['running', 'stopped', 'failed', 'interrupted', 'conflict'];

/** Only a complete replay that passes the engine's checks (recorded versions must match the recording) comes back. */
export function asCandidate(state: AgentState, x: unknown): Version | null {
  if (typeof x !== 'object' || x === null) return null;
  const { id, skill, source, answers } = x as Record<string, unknown>;
  if (!isString(id) || !isString(skill) || (source !== 'recorded' && source !== 'local')) return null;
  if (typeof answers !== 'object' || answers === null || !Object.values(answers).every(isString)) return null;
  const version: Version = { id, skill, source, answers: { ...answers } as Record<string, string> };
  try {
    evaluate(state, version);
    return version;
  } catch {
    return null;
  }
}

/** Invalid parts are dropped one by one. A replay still marked running was cut by a reload: it is now interrupted. */
export function readRecovery(raw: string | null, state: AgentState): Recovery {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) data = parsed as Record<string, unknown>;
  } catch { /* nothing kept */ }
  const r = data.replay as Record<string, unknown> | null | undefined;
  const valid = typeof r === 'object' && r !== null && isString(r.skill) && Number.isInteger(r.done)
    && (r.done as number) >= 0 && (r.done as number) <= TOTAL && OUTCOMES.includes(r.outcome as string) && isString(r.message);
  const replay = valid ? {
    ...(isString(r.checkpoint) && r.checkpoint.length <= 64 ? { checkpoint: r.checkpoint } : {}),
    skill: r.skill as string, done: r.done as number, message: r.message as string,
    outcome: r.outcome === 'running' ? 'interrupted' : r.outcome as ReplayOutcome,
  } : null;
  return { replay, draft: isString(data.draft) ? data.draft : null, result: asCandidate(state, data.result) };
}

export interface Situation {
  recovery: Recovery;
  /** This tab's last save was refused because another tab saved since. */
  conflict: boolean;
  busy: boolean;
  state: AgentState;
  candidate: Version | null;
  draft: string;
  /** A replay can run here (local model, or the complete result of these instructions is kept). */
  canReplay: boolean;
  /** Decisions last until reload only. */
  transient?: boolean;
}

function resultLine(state: AgentState, version: Version, prefix: string) {
  const { after, total } = evaluate(state, version);
  const name = version.source === 'recorded' ? 'version ' + version.id : 'your local replay';
  return `${prefix}: ${name}, ${after}/${total} in agreement with the references.`;
}

/** What the recovery panel says and offers, or null when nothing is kept apart. */
export function describe(s: Situation): RecoveryView | null {
  if (s.busy) return null;
  const { recovery, state, candidate, draft } = s;
  const shown = (text: string | null | undefined) => text === draft;
  const draftKept = recovery.draft !== null && !shown(recovery.draft) ? recovery.draft : null;
  const decisions = s.transient
    ? 'Your decisions, until this page reloads: storage is unavailable.'
    : `Your decisions and ${state.corrections.length} saved ${state.corrections.length === 1 ? 'test' : 'tests'}, in this browser.`;

  if (s.conflict) {
    const kept = [];
    if (recovery.result) kept.push(`The complete replay of your instructions (${TOTAL} answers), in this tab.`);
    if (recovery.draft !== null) kept.push('Your edited instructions, in this tab.');
    return {
      title: 'Another tab saved newer decisions',
      summary: 'This tab saved nothing over them and activated nothing. Load the latest decisions, then review what this tab kept.',
      kept, lost: [], steps: [{ step: 'sync', label: 'Load the latest decisions' }],
    };
  }

  const replay = recovery.replay;
  const previous = recovery.result ?? candidate;
  const steps: RecoveryView['steps'] = [];
  const kept: string[] = [decisions];
  const lost: string[] = [];
  let title: string;
  let summary: string;

  if (replay && replay.outcome !== 'conflict') {
    const at = `${replay.done} of ${TOTAL} tickets`;
    title = replay.outcome === 'interrupted' ? 'The replay was interrupted by a reload'
      : replay.outcome === 'stopped' ? 'Replay stopped. Nothing was activated.'
      : 'The replay failed. Nothing was activated.';
    summary = replay.outcome === 'failed'
      ? `It stopped after ${at}: ${replay.message || 'the local service gave no reason.'}`
      : `It had answered ${at}. No partial result can be reviewed or approved.`;
    kept.push('The instructions it was replaying, in this tab.');
    if (replay.checkpoint) {
      kept.push('The local server can reuse completed answers for up to 30 minutes. If unavailable, the replay starts over.');
    } else if (replay.done > 0) {
      lost.push(`The ${replay.done} answers from the incomplete run. No checkpoint is available.`);
    }
    const retry = shown(replay.skill) ? 'Replay again' : 'Replay those instructions again';
    if (s.canReplay) steps.push({ step: 'resume', label: replay.checkpoint ? 'Resume replay' : retry });
  } else if (replay && recovery.result) {
    title = 'Your complete replay is kept apart';
    summary = 'Another tab saved first. The replay is now compared with the latest decisions, and only a review here can lead to a decision.';
  } else if (draftKept !== null) {
    title = 'Your edited instructions are kept apart';
    summary = 'They were not saved with the decisions. Restore them to keep editing or replay them.';
  } else {
    return null;
  }

  if (previous) {
    const apart = !!recovery.result && replay?.outcome === 'conflict';
    kept.push(resultLine(state, previous, apart ? 'Complete replay kept apart' : 'Last complete result'));
    if (!shown(previous.skill) || !candidate) steps.push({ step: 'review', label: apart ? 'Review the kept replay' : 'Show the last complete result' });
  }
  if (draftKept !== null) {
    if (draftKept !== replay?.skill) kept.push('Your edited instructions, in this tab.');
    steps.push({ step: 'restore-draft', label: draftKept === replay?.skill ? 'Edit those instructions' : 'Restore your edited instructions' });
  }
  steps.push({ step: 'dismiss', label: 'Discard recovery copy' });
  return { title, summary, kept, lost, steps };
}
