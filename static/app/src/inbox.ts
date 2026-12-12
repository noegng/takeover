import { ticketGuide } from './ticket-guide.ts';
// Inbox view rule: which of the 49 recorded tickets to list, for a search and a filter. Pure, no UI.
// Imports only the recorded data and the state types, so the workspace can import it without a cycle.
import { recordedRouting, type RecordedRoutingCase } from './routing-data.ts';
import type { AgentState } from './takeover-types.ts';

export type InboxFilter = 'pending' | 'protected' | 'all';

const INCIDENT = recordedRouting.incident;

/**
 * pending: the active agent differs from Jira and no person has corrected the ticket yet.
 * protected: every corrected ticket, most recent correction first.
 * all: the 49 tickets.
 * The query is split into words; each must appear in the title, key, Jira team, active team or corrected team,
 * without case. The incident comes first when listed, then data order (protected: recent correction first).
 */
export function ticketsFor(state: AgentState, query: string, filter: InboxFilter): RecordedRoutingCase[] {
  const corrected = new Map(state.corrections.map((c, index) => [c.issueKey, { team: c.team, index }]));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  const listed = recordedRouting.cases.filter((c) => {
    const correction = corrected.get(c.issueKey);
    const active = state.active.answers[c.issueKey];
    if (filter === 'protected' && !correction) return false;
    if (filter === 'pending' && (correction || active === c.jira)) return false;
    const haystack = [ticketGuide(c.issueKey).plain, c.input.summary, c.issueKey, c.jira, active, correction?.team].join('\n').toLowerCase();
    return words.every((word) => haystack.includes(word));
  });

  const recency = (c: RecordedRoutingCase) => (filter === 'protected' ? -(corrected.get(c.issueKey)?.index ?? 0) : 0);
  const rank = (c: RecordedRoutingCase) => (c.issueKey === INCIDENT ? -Infinity : recency(c));
  // Array.prototype.sort is stable: equal ranks keep the data order.
  return listed.sort((a, b) => rank(a) - rank(b));
}
