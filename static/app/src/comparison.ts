// Compares two skills' decisions with the decision Jira recorded. Pure: tested with `node --test`.

/** How the second skill's answer moved against the Jira decision, the first skill being the reference. */
export type OutcomeKind = 'fixed' | 'regressed' | 'both_match' | 'both_miss' | 'changed_still_wrong';

export interface CaseOutcome {
  kind: OutcomeKind;
  /** Each answer read as an allowed label, or null when it is not exactly one label. */
  labels: [string | null, string | null];
}

/** One allowed label, case and trailing punctuation ignored; anything longer is unreadable (null). */
export function readLabel(answer: string, labels: readonly string[]): string | null {
  const word = answer.trim().replace(/[.!]+$/, '').toLowerCase();
  return labels.find((label) => label.toLowerCase() === word) ?? null;
}

export function compareCase(decisions: readonly [string, string], observed: string, labels: readonly string[]): CaseOutcome {
  const read: [string | null, string | null] = [readLabel(decisions[0], labels), readLabel(decisions[1], labels)];
  const [first, second] = read.map((label) => label === observed);
  const kind: OutcomeKind = first && second ? 'both_match'
    : second ? 'fixed'
    : first ? 'regressed'
    : read[0] === read[1] ? 'both_miss' : 'changed_still_wrong';
  return { kind, labels: read };
}

export interface RunScore { total: number; matches: [number, number]; fixed: number; regressed: number }

export function scoreRun(cases: readonly { decisions: [string, string]; jira: { after: string } }[], labels: readonly string[]): RunScore {
  const kinds = cases.map((c) => compareCase(c.decisions, c.jira.after, labels).kind);
  const count = (...wanted: OutcomeKind[]) => kinds.filter((k) => wanted.includes(k)).length;
  return {
    total: cases.length,
    matches: [count('both_match', 'regressed'), count('both_match', 'fixed')],
    fixed: count('fixed'),
    regressed: count('regressed'),
  };
}
