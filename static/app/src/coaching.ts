import { teamName } from './teams.ts';
// Coaching: short review sessions of a few disagreements, recurring patterns in the corrections people made,
// and quick reasons to pick from. Pure, no UI. Reads the recorded Kafka titles and the state, writes nothing.
import { ticketsFor } from './inbox.ts';
import { recordedCase } from './routing-data.ts';
import type { AgentState, Correction } from './takeover-types.ts';

export const SESSION_SIZE = 5;

/** The tickets of one session, chosen once at its start so the count does not move under the reviewer. */
export interface ReviewSession {
  keys: string[];
}

export interface SessionProgress {
  /** Session tickets that now have a correction, in session order. */
  done: string[];
  left: string[];
  /** Next ticket to show: the first one left that was not skipped, then the skipped ones. Null when complete. */
  next: string | null;
  /** done + 1, capped at total: the "2" of "2 of 5". */
  position: number;
  total: number;
  complete: boolean;
}

/** Corrections that moved several tickets from the same agent answer to the same team. */
export interface RecurringPattern {
  from: string;
  to: string;
  /** Corrected tickets, in correction order. */
  tickets: string[];
  /** Title terms found in at least two of these titles: most titles first, then pairs before single words. */
  terms: string[];
  /** Pending tickets where the agent gives `from` and the title shares a term: likely the same mistake. */
  alsoAffects: string[];
}

export interface SessionSummary {
  /** Session tickets corrected to Jira's team, against the agent. */
  toJira: string[];
  /** Session tickets where the person kept the agent's answer. */
  keptAgent: string[];
  /** Session tickets corrected to a third team. */
  other: string[];
  /** Recurring patterns that include at least one ticket of the session. */
  patterns: RecurringPattern[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'from', 'with', 'into', 'onto', 'when', 'after', 'before', 'that', 'this', 'its', 'are', 'was',
  'not', 'does', 'doesn', 'don', 'can', 'could', 'should', 'would', 'have', 'has', 'due', 'via', 'add', 'use', 'kafka',
]);

function ticket(issueKey: string) {
  const found = recordedCase(issueKey);
  if (!found) throw new Error(`${issueKey} is not one of the replayed tickets.`);
  return found;
}

/**
 * Lower-case words of a title (camelCase split, hyphens and punctuation as spaces), then the pairs of words that are
 * adjacent in the title. Stop words, numbers and words under three letters are dropped and break a pair.
 */
export function titleTerms(title: string): string[] {
  const raw = title
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const kept = raw.map((word) => (word.length < 3 || /^\d+$/.test(word) || STOP_WORDS.has(word) ? null : word));
  const words = kept.filter((word): word is string => word !== null);
  const pairs = kept.flatMap((word, i) => {
    const following = kept[i + 1];
    return word && following ? [word + ' ' + following] : [];
  });
  return [...new Set([...words, ...pairs])];
}

const termsOf = (issueKey: string) => new Set(titleTerms(ticket(issueKey).input.summary));

/**
 * Up to `size` pending tickets (the agent differs from Jira, nobody corrected them yet), in inbox order: incident
 * first. Skipped tickets come after the others so a new session does not open on the one just put aside.
 */
export function startSession(state: AgentState, options: { size?: number; skipped?: readonly string[] } = {}): ReviewSession {
  const { size = SESSION_SIZE, skipped = [] } = options;
  if (!Number.isInteger(size) || size < 1) throw new Error('A session size must be a positive integer.');
  const pending = ticketsFor(state, '', 'pending').map((c) => c.issueKey);
  const fresh = pending.filter((k) => !skipped.includes(k));
  const putAside = pending.filter((k) => skipped.includes(k));
  return { keys: [...fresh, ...putAside].slice(0, size) };
}

export function sessionProgress(session: ReviewSession, state: AgentState, skipped: readonly string[]): SessionProgress {
  const corrected = new Set(state.corrections.map((c) => c.issueKey));
  const done = session.keys.filter((k) => corrected.has(k));
  const left = session.keys.filter((k) => !corrected.has(k));
  const next = left.find((k) => !skipped.includes(k)) ?? left[0] ?? null;
  const total = session.keys.length;
  return { done, left, next, position: Math.min(done.length + 1, total), total, complete: left.length === 0 };
}

/** A correction that changes the agent's answer: keeping the agent's choice teaches nothing new. */
const changesAgent = (state: AgentState, c: Correction) => state.active.answers[c.issueKey] !== c.team;

/** Groups of two or more corrections with the same agent answer and the same corrected team, largest first. */
export function recurringPatterns(state: AgentState): RecurringPattern[] {
  const groups = new Map<string, Correction[]>();
  for (const c of state.corrections.filter((c) => changesAgent(state, c))) {
    const id = state.active.answers[c.issueKey] + '\n' + c.team;
    groups.set(id, [...(groups.get(id) ?? []), c]);
  }
  const pending = ticketsFor(state, '', 'pending').map((c) => c.issueKey);

  const patterns = [...groups.values()].filter((group) => group.length >= 2).map((group): RecurringPattern => {
    const from = state.active.answers[group[0]!.issueKey]!;
    const tickets = group.map((c) => c.issueKey);
    const counts = new Map<string, number>();
    for (const term of tickets.flatMap((key) => [...termsOf(key)])) counts.set(term, (counts.get(term) ?? 0) + 1);
    const terms = [...counts]
      .filter(([, n]) => n >= 2)
      .sort(([a, n], [b, m]) => m - n || b.split(' ').length - a.split(' ').length)
      .map(([term]) => term);
    const alsoAffects = pending.filter((k) =>
      state.active.answers[k] === from && [...termsOf(k)].some((term) => terms.includes(term)));
    return { from, to: group[0]!.team, tickets, terms, alsoAffects };
  });
  // Array.prototype.sort is stable: equal sizes keep the order of their first correction.
  return patterns.sort((a, b) => b.tickets.length - a.tickets.length);
}

/**
 * Reasons to offer when a person sends `issueKey` to `team`, best first, without duplicates:
 * 1. earlier reasons for the same team whose title shares terms with this one (most shared, then most recent);
 * 2. one sentence per recurring pattern that this answer follows and whose terms appear in the title;
 * 3. a plain sentence naming the team and the agent's answer;
 * 4. the other earlier reasons for the same team, most recent first.
 */
export function quickReasons(state: AgentState, issueKey: string, team: string, limit = 3): string[] {
  const terms = termsOf(issueKey);
  const agent = state.active.answers[issueKey];
  const shared = (key: string) => [...termsOf(key)].filter((term) => terms.has(term)).length;

  const earlier = state.corrections
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.issueKey !== issueKey && c.team === team)
    .map((c) => ({ reason: c.reason.trim(), index: c.index, score: shared(c.issueKey) }))
    .sort((a, b) => b.score - a.score || b.index - a.index);

  const fromPatterns = recurringPatterns(state)
    .filter((p) => p.from === agent && p.to === team)
    .flatMap((p) => {
      const term = p.terms.find((t) => terms.has(t));
      return term ? [`Titles about “${term}” go to ${teamName(team)}, not ${teamName(agent!)}.`] : [];
    });
  const ownership = team === 'streams' ? 'Streams task processing'
    : team === 'clients' ? 'Client library behavior' : 'Broker-side group coordination';
  const plain = `${ownership} belongs to ${teamName(team)}${agent === team ? '' : ', not ' + teamName(agent!)}.`;

  const candidates = [
    ...earlier.filter((c) => c.score > 0).map((c) => c.reason),
    ...fromPatterns,
    plain,
    ...earlier.filter((c) => c.score === 0).map((c) => c.reason),
    `The affected component is maintained by ${teamName(team)}.`,
  ];
  const seen = new Set<string>();
  return candidates.filter((reason) => {
    const id = reason.toLowerCase();
    if (!reason || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, limit);
}

export function sessionSummary(session: ReviewSession, state: AgentState): SessionSummary {
  const corrections = new Map(state.corrections.map((c) => [c.issueKey, c.team]));
  const corrected = session.keys.filter((k) => corrections.has(k));
  const teamOf = (k: string) => corrections.get(k);
  const toJira = corrected.filter((k) => teamOf(k) === ticket(k).jira && teamOf(k) !== state.active.answers[k]);
  const keptAgent = corrected.filter((k) => teamOf(k) === state.active.answers[k]);
  const other = corrected.filter((k) => !toJira.includes(k) && !keptAgent.includes(k));
  const patterns = recurringPatterns(state).filter((p) => p.tickets.some((k) => session.keys.includes(k)));
  return { toJira, keptAgent, other, patterns };
}
