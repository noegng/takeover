// Sentences of the page that state facts about the recorded run: built from the data so they cannot drift from it.
// Pure: tested with `node --test`.
import { readLabel } from './comparison.ts';
import type { MaskedInput } from './contract.ts';
import type { RecordedRoutingCase } from './routing-data.ts';

interface RunFacts {
  cases: readonly { input: MaskedInput }[];
  project: string;
  model: string;
  settings: string;
  labels: readonly string[];
  retrievedOn: string;
}

/** "9 Dec 2026" from an ISO date or instant, in UTC so it does not depend on the viewer. */
export const day = (iso: string): string => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A rounded duration: seconds under 90 s, then minutes, hours, days. */
export function elapsed(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 90) return plural(s, 'second');
  if (s < 90 * 60) return plural(Math.round(s / 60), 'minute');
  if (s < 36 * 3600) return plural(Math.round(s / 3600), 'hour');
  return plural(Math.round(s / 86_400), 'day');
}

/** First line of the hook: where Skill A sends the incident and, if it changed after triage, its new priority. */
export function hookLine(c: RecordedRoutingCase, labels: readonly string[]): string {
  const right = readLabel(c.answers[0], labels) === c.jira;
  const sends = `Skill A sends ${c.issueKey} to ${right ? 'the team Jira chose' : 'the wrong team'}.`;
  const next = c.priority.next;
  if (!next || next.to === c.priority.atDecision) return sends;
  // The decision is 1 ms after the cutoff (strict replay).
  return `${sends} ${elapsed(Date.parse(next.at) - (Date.parse(c.cutoff) + 1))} after triage, it became a ${next.to}.`;
}

const FIELD_NAMES: Record<keyof MaskedInput, string> = { asOf: 'date', summary: 'title', issueType: 'type', status: 'status' };

/** The fields every recorded input carries, named as a reader would: "date, title, type and status". */
export function fieldsSeen(cases: readonly { input: MaskedInput }[]): string {
  const names = (Object.keys(FIELD_NAMES) as (keyof MaskedInput)[])
    .filter((key) => cases.length > 0 && cases.every((c) => typeof c.input[key] === 'string'))
    .map((key) => FIELD_NAMES[key]);
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const atCapture = (run: Pick<RunFacts, 'retrievedOn'>): string => `At capture, ${day(run.retrievedOn)}`;

export function limits(run: RunFacts): string {
  return `Limits: ${run.cases.length} tickets, one project (${run.project}), the agent sees ${fieldsSeen(run.cases)} only, ${run.model} run locally, and the line was written after seeing the incident.`;
}

export function incidentNote(c: RecordedRoutingCase, run: RunFacts): string {
  return `Read as captured on ${day(run.retrievedOn)}, the ticket already shows the answer. The replay only gets the left plate: ${fieldsSeen(run.cases)}, 1 ms before the decision. At capture it was ${c.today.status} with priority ${c.today.priority}; at triage it was ${c.priority.atDecision}.`;
}

/** The first two items of "About these results". */
export function aboutLines(run: RunFacts): [string, string] {
  return [
    `Source: public tickets of the ${run.project} project on the Apache Jira (REST v2), retrieved ${day(run.retrievedOn)}. A case is the first time a person set the component on an empty field. Only the ${fieldsSeen(run.cases)} at that instant reach the agent; the key, priority and anything later are removed.`,
    `The recorded run: ${run.model} on a laptop (${run.settings}), the ${plural(run.labels.length, 'main component')} only, ${fieldsSeen(run.cases)} as input, one project. The line was written after seeing the incident. It shows how a change reads, not how well a skill performs.`,
  ];
}

/** The page title: what the change did, in one short sentence a juror reads at a glance. */
export function title(changed: number, row: { fixed: number; broken: number }): string {
  const what = changed === 1 ? 'One line' : `A ${changed}-line change`;
  const fixed = row.fixed === 0 ? 'fixed nothing' : `fixed ${plural(row.fixed, 'ticket')}`;
  const broke = row.broken === 0 ? 'broke none' : `broke ${row.broken}`;
  return `${what} ${fixed} and ${broke}.`;
}

/** The sentence under the title: what was replayed, and as of when. */
export const lead = (run: Pick<RunFacts, 'cases' | 'project'>): string =>
  `Replayed on ${run.cases.length} past ${run.project.charAt(0) + run.project.slice(1).toLowerCase()} tickets, each as Jira knew it before triage.`;
