import run from './routing-run.json' with { type: 'json' };
import type { MaskedInput } from './contract.ts';

/** The ticket as the agent saw it, 1 ms before a person chose its component (strict replay, masked). */
export type CaseInput = MaskedInput;

export interface RecordedRoutingCase {
  issueKey: string;
  cutoff: string;
  /** The component a person chose in Jira: the reference, which can be contested. */
  jira: string;
  input: CaseInput;
  answers: [string, string];
  /** The same ticket on the day it was downloaded, decision included. Never sent to the agent. */
  today: { summary: string; components: string[]; status: string; priority: string };
  /** Priority when the component was chosen, and its first change after that. Never sent to the agent. */
  priority: { atDecision: string; next: { at: string; to: string } | null };
}

function pair(values: readonly string[], where: string): [string, string] {
  const [first, second, ...rest] = values;
  if (first === undefined || second === undefined || rest.length > 0) throw new Error(`routing-run.json: ${where} needs exactly two values`);
  return [first, second];
}

/** The 7 B run recorded on 9 Dec 2026 (scripts/record-routing-run.mjs). Shown, never re-run, by this module. */
export const recordedRouting = {
  ...run,
  skills: pair(run.skills, 'skills'),
  cases: run.cases.map((c): RecordedRoutingCase => ({ ...c, answers: pair(c.answers, c.issueKey) })),
};

export const recordedCase = (issueKey: string): RecordedRoutingCase | undefined => recordedRouting.cases.find((c) => c.issueKey === issueKey);
