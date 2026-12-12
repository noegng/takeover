// The same test on three projects: one added line each, the same local 7 B model. Pure: tested with `node --test`.
import type { Report } from './routing.ts';

export interface Experiment {
  project: string;
  /** Where the tickets come from, as a reader would name it. */
  site: string;
  incident: string;
  tickets: number;
  matches: [number, number];
  /** Tickets the line moved onto the team Jira chose, the incident included. */
  fixed: number;
  /** Tickets Skill A routed like Jira and Skill B no longer does, the incident included. */
  broken: number;
  incidentFixed: boolean;
  recordedOn: string;
}

/** One row of the table, read from a classified run so the figures cannot drift from the board. */
export function summarize(report: Report): Pick<Experiment, 'tickets' | 'matches' | 'fixed' | 'broken' | 'incidentFixed'> {
  const kinds = report.moves.filter((m) => !m.contested).map((m) => m.kind);
  return {
    tickets: report.score.total,
    matches: report.score.matches,
    fixed: kinds.filter((k) => k === 'fixed').length,
    broken: kinds.filter((k) => k === 'regressed').length,
    incidentFixed: report.incident?.kind === 'fixed',
  };
}

/**
 * Recorded on 10 Dec 2026 (spikes/routing-projects/PROTOCOL.md, runs/*-ab-1.json, a second pass identical).
 * `experiments.test.ts` recomputes every figure from those files.
 */
export const otherExperiments: readonly Experiment[] = [
  { project: 'ReactOS', site: 'jira.reactos.org', incident: 'CORE-20874', tickets: 101, matches: [79, 82], fixed: 7, broken: 4, incidentFixed: true, recordedOn: '2026-12-10' },
  { project: 'MariaDB', site: 'jira.mariadb.org', incident: 'MDEV-40485', tickets: 132, matches: [120, 117], fixed: 0, broken: 3, incidentFixed: false, recordedOn: '2026-12-10' },
];
