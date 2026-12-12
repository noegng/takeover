// What a skill change does to routing decisions, read against the component a person chose in Jira.
// Pure: tested with `node --test`.
import { compareCase, type OutcomeKind } from './comparison.ts';
import type { ReplayRequest } from './contract.ts';
import type { RunOutcome } from './bridge.ts';

export interface RoutedCase { issueKey: string; jira: string; answers: readonly [string, string] }

/**
 * Where a ticket is listed: the incident first, then what the line broke, fixed, or changed without fixing.
 * `unreadable`: an answer is not exactly one team, so the ticket cannot pass for an unchanged decision.
 */
export type Group = 'incident' | 'regressed' | 'fixed' | 'changed_still_wrong' | 'unreadable' | 'unchanged';

export interface Move {
  issueKey: string;
  jira: string;
  /** Skill A's and Skill B's answers read as one label, null when not exactly one label. */
  from: string | null;
  to: string | null;
  kind: OutcomeKind;
  group: Group;
  contested: boolean;
}

export interface Report {
  moves: Move[];
  incident: Move | undefined;
  /** Contested tickets are left out of the score, not of the list. */
  score: { total: number; matches: [number, number] };
  counts: { moved: number; unchanged: number; unchangedMatch: number; unchangedMiss: number; unreadable: number };
  contested: number;
}

const ORDER: Record<Group, number> = { incident: 0, regressed: 1, fixed: 2, changed_still_wrong: 3, unreadable: 4, unchanged: 5 };

function groupOf(issueKey: string, incident: string, kind: OutcomeKind, from: string | null, to: string | null): Group {
  if (issueKey === incident) return 'incident';
  if (from === null || to === null) return kind === 'regressed' || kind === 'fixed' ? kind : 'unreadable';
  return kind === 'both_match' || kind === 'both_miss' ? 'unchanged' : kind;
}

export function classify(cases: readonly RoutedCase[], labels: readonly string[], incident: string, contested: ReadonlySet<string> = new Set()): Report {
  const moves = cases.map((c): Move => {
    const { kind, labels: [from, to] } = compareCase(c.answers, c.jira, labels);
    const group = groupOf(c.issueKey, incident, kind, from, to);
    return { issueKey: c.issueKey, jira: c.jira, from, to, kind, group, contested: contested.has(c.issueKey) };
  }).sort((x, y) => ORDER[x.group] - ORDER[y.group]);
  const counted = moves.filter((m) => !m.contested);
  const unreadable = moves.filter((m) => m.group === 'unreadable');
  const still = moves.filter((m) => m.from === m.to && m.group !== 'unreadable');
  return {
    moves,
    incident: moves.find((m) => m.group === 'incident'),
    score: { total: counted.length, matches: [counted.filter((m) => m.from === m.jira).length, counted.filter((m) => m.to === m.jira).length] },
    counts: {
      moved: moves.length - still.length - unreadable.length,
      unchanged: still.length,
      unchangedMatch: still.filter((m) => m.to === m.jira).length,
      unchangedMiss: still.filter((m) => m.to !== m.jira).length,
      unreadable: unreadable.length,
    },
    contested: moves.length - counted.length,
  };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function incidentLine(m: Move): string {
  if (m.contested) return `Incident reference contested: ${m.issueKey} is set aside, so the line is not judged on it.`;
  if (m.kind === 'fixed') return `The line fixes ${m.issueKey}.`;
  if (m.kind === 'both_match') return `${m.issueKey} already went to the team Jira chose, before and after the line.`;
  if (m.kind === 'regressed') return `The line breaks ${m.issueKey}, which already went to the team Jira chose.`;
  return `The line still misses ${m.issueKey}.`;
}

/** Headline and score line, computed so they cannot drift from the rows shown under them. */
export function verdict(r: Report): { headline: string[]; score: string; setAside: string | null } {
  const broken = r.moves.filter((m) => m.group === 'regressed' && !m.contested);
  const side = broken.length === 0 ? 'No other ticket moved away from the team Jira chose.'
    : broken.length === 1 ? `It also sends ${broken[0]!.issueKey} away from the team Jira chose.`
    : `It also sends ${broken.length} other tickets away from the team Jira chose.`;
  const [a, b] = r.score.matches;
  const moved = r.counts.moved === 0 ? 'No decision moved.' : `${plural(r.counts.moved, 'decision')} moved, ${r.counts.unchanged} did not.`;
  const unreadable = r.counts.unreadable ? ` ${plural(r.counts.unreadable, 'ticket')} with an answer that is not one team.` : '';
  const aside = r.contested ? ` ${plural(r.contested, 'contested ticket')} set aside.` : '';
  const contested = r.moves.filter((m) => m.contested).map((m) => m.group === 'incident' ? `${m.issueKey} (the incident)` : m.issueKey)
    .sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
  return {
    headline: [...(r.incident ? [incidentLine(r.incident)] : []), side],
    score: `Skill A matched Jira on ${a} of ${plural(r.score.total, 'ticket')}, Skill B on ${b}. ${moved}${unreadable}${aside}`,
    setAside: contested.length ? `Set aside from the score: ${contested.join(', ')}.` : null,
  };
}

/** Per skill: was its text edited since the recording, and if not, how many answers came back the same. */
export function compareWithRecorded(now: readonly RoutedCase[], skills: readonly [string, string], recorded: { skills: readonly [string, string]; cases: readonly RoutedCase[] }): [string, string] {
  const line = (i: 0 | 1): string => {
    const name = i === 0 ? 'Skill A' : 'Skill B';
    if (skills[i] !== recorded.skills[i]) return `${name}: text edited, so there is no recorded answer to compare.`;
    const pairs = now.flatMap((c) => {
      const before = recorded.cases.find((r) => r.issueKey === c.issueKey);
      return before ? [c.answers[i].trim() === before.answers[i].trim()] : [];
    });
    return `${name}: same text as recorded, same answer on ${pairs.filter(Boolean).length} of ${plural(pairs.length, 'ticket')}.`;
  };
  return [line(0), line(1)];
}

export type ReplayAllOutcome =
  | { status: 'done'; answers: Record<string, [string, string]> }
  | { status: 'failed'; issueKey: string; done: number; message: string }
  | { status: 'stale' };

/**
 * Replays every ticket in order through the `runReplay` contract, one call per ticket; stops at the first failure,
 * including an answer computed on another instant than the one asked (it could not be compared with Jira's choice).
 */
export async function replayAll(
  cases: readonly { issueKey: string; cutoff: string }[],
  skills: [string, string],
  runOne: (request: ReplayRequest) => Promise<RunOutcome>,
  { isCurrent, onProgress }: { isCurrent: () => boolean; onProgress: (done: number) => void },
): Promise<ReplayAllOutcome> {
  const answers: Record<string, [string, string]> = {};
  for (const [done, c] of cases.entries()) {
    const outcome = await runOne({ issueKey: c.issueKey, cutoff: c.cutoff, skills });
    if (!isCurrent()) return { status: 'stale' };
    if (!outcome.ok) return { status: 'failed', issueKey: c.issueKey, done, message: outcome.message };
    if (Date.parse(outcome.result.input.asOf) !== Date.parse(c.cutoff)) {
      return { status: 'failed', issueKey: c.issueKey, done, message: 'The replay answered for another instant than the one requested.' };
    }
    answers[c.issueKey] = outcome.result.decisions;
    onProgress(done + 1);
  }
  return { status: 'done', answers };
}
