/**
 * A safer wording for a risky rule, chosen deterministically from the project's own corrections. Pure.
 *
 * When a measured rule contradicts a shared test or changes a Jira decision, the other terms of the recurring
 * corrections to the same team are measured the same way. The first one, in pattern order, that keeps every
 * correction the measured rule supports, contradicts nothing, changes no Jira decision and disagrees with no active
 * rule is offered. Nothing is offered when the measure itself is incomplete (a hidden or unmeasured shared test).
 *
 * The result separates the corrections behind the rule (`support`) from the other tickets it mentions (`outside`):
 * the support was used to find the wording, so only `outside` says anything beyond it, and a handful of past titles
 * is no evidence that the rule holds on new tickets. Offering never approves: the page measures the alternative as a
 * new server measure, and approval checks that measure's revision.
 */
import { conflictingKeys, recurringPatterns, ruleTerm, simulate } from './routing-loop.mjs';

const MAX_CANDIDATES = 20;

/** Corrections the rule agrees with: a person moved the ticket to the rule's team in a shared test. */
export function supportOf(report) {
  return report.examples.filter((e) => e.outcome === 'fixes' && e.source === 'test').map((e) => e.key);
}

const risky = (report, active) => report.counts['breaks-test'] > 0 || report.counts.breaks > 0 || conflictingKeys(report, active).length > 0;
const safe = (report, active) => report.blockers.length === 0 && !risky(report, active);

/**
 * @param report a `simulate` result for the measured rule
 * @param {{hidden?: number, active?: {term: string, team: string}[]}} options hidden: shared tests this user cannot open
 */
export function saferAlternative(report, decisions, tests, { hidden = 0, active = [] } = {}) {
  if (hidden > 0 || report.unmeasuredTests.length > 0 || !risky(report, active)) return null;
  const support = supportOf(report);
  if (support.length === 0) return null;
  const taken = new Set([report.rule.term, ...active.map((r) => r.term)]);
  const candidates = [...new Set(recurringPatterns(decisions, tests)
    .filter((p) => p.to === report.rule.team)
    .flatMap((p) => p.terms))]
    .filter((term) => !taken.has(term) && ruleTerm(term) === term)
    .slice(0, MAX_CANDIDATES);
  for (const term of candidates) {
    const candidate = simulate({ term, team: report.rule.team }, decisions, tests);
    const covered = new Set(supportOf(candidate));
    if (!safe(candidate, active) || !support.every((key) => covered.has(key))) continue;
    return {
      rule: candidate.rule,
      text: candidate.text,
      measured: candidate.measured,
      counts: candidate.counts,
      support: supportOf(candidate),
      outside: candidate.examples.filter((e) => !covered.has(e.key)).map(({ key, title, outcome }) => ({ key, title, outcome })),
    };
  }
  return null;
}
