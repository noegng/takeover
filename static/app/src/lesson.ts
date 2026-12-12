import { recurringPatterns, titleTerms } from './coaching.ts';
import { recordedRouting } from './routing-data.ts';
import type { AgentState } from './takeover-types.ts';

const terms = new Map(recordedRouting.cases.map(c => [c.issueKey, titleTerms(c.input.summary)]));

// A repeated reassignment alone is not enough to suggest an instruction.
// Cite only tickets containing the actual trigger, never all tickets for the team.
export function lesson(state: AgentState, dismissed: string[]) {
  for (const group of recurringPatterns(state)) {
    if (group.tickets.length < 3) continue;
    for (const term of group.terms) {
      const keys = group.tickets.filter(key => terms.get(key)?.includes(term));
      const id = JSON.stringify([group.from, group.to]);
      if (keys.length < 2 || dismissed.includes(id)) continue;
      const rule = `When the title mentions “${term}” and you would choose ${group.from}, route it to ${group.to} instead.`;
      const active = state.active.skill;
      if (active.includes(rule)) continue;
      const index = active.lastIndexOf('Answer with one label');
      const skill = index < 0 ? active + ' ' + rule : active.slice(0, index) + rule + ' ' + active.slice(index);
      return { id, keys, total: group.tickets.length, from: group.from, team: group.to, term, rule, skill };
    }
  }
  return null;
}
