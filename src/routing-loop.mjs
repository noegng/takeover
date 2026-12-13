/**
 * Supervision loop for the routing decisions of one Jira project. Pure: no Jira, no store, no model.
 *
 * Inputs are the decisions people recorded in Jira (the component they set, and the title as Jira showed it just
 * before) and the shared tests the team saved. Outputs are recurring correction patterns, a rule written from a
 * fixed template, and a deterministic simulation of that rule's wording on the same historical titles.
 *
 * The simulation applies the rule literally ("the title mentions X → team Y"). It is not an agent's answer and it
 * predicts nothing about how a model would read the rule. Tickets the rule does not mention are left out of the
 * measure instead of being guessed.
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'from', 'with', 'into', 'onto', 'when', 'after', 'before', 'that', 'this', 'its', 'are', 'was',
  'not', 'does', 'doesn', 'don', 'can', 'could', 'should', 'would', 'have', 'has', 'due', 'via', 'add', 'use',
]);

/**
 * Lower-case words of a title (camelCase split, punctuation as spaces), then the pairs of adjacent words. Stop words,
 * numbers and words under three letters are dropped and break a pair. Same rule as the Kafka demo's coaching.
 */
export function titleTerms(title) {
  const raw = String(title)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const kept = raw.map((word) => (word.length < 3 || /^\d+$/.test(word) || STOP_WORDS.has(word) ? null : word));
  const words = kept.filter((word) => word !== null);
  const pairs = kept.flatMap((word, i) => (word && kept[i + 1] ? [`${word} ${kept[i + 1]}`] : []));
  return [...new Set([...words, ...pairs])];
}

/** The single term a person typed, normalised the way titles are; null when it is not one word or one pair. */
export function ruleTerm(input) {
  const terms = titleTerms(typeof input === 'string' ? input : '');
  const longest = terms.at(-1);
  if (!longest) return null;
  const words = longest.split(' ');
  // "state store" gives [state, store, state store]; a single word gives itself. Anything longer is refused.
  if (words.length === 1 && terms.length === 1) return longest;
  if (words.length === 2 && terms.length === 3) return longest;
  return null;
}

const mentions = (title, term) => titleTerms(title).includes(term);

/** The reference for a ticket: the team's shared test when there is one, else the decision recorded in Jira. */
function referenceOf(decision, test) {
  return test ? { team: test.team, source: 'test' } : { team: decision.jira, source: 'jira' };
}

/**
 * Tests whose team differs from the decision recorded in Jira, i.e. a person corrected Jira.
 * @param {{key: string, title: string, jira: string}[]} decisions
 * @param {{key: string, team: string, reason: string, at: string}[]} tests
 */
export function corrections(decisions, tests) {
  const byKey = new Map(decisions.map((d) => [d.key, d]));
  return tests
    .filter((t) => byKey.has(t.key) && byKey.get(t.key).jira !== t.team)
    .map((t) => ({ key: t.key, from: byKey.get(t.key).jira, to: t.team, reason: t.reason, at: t.at }))
    .sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

/**
 * Two or more corrections from the same Jira team to the same new team whose titles share at least one term.
 * Terms come most shared first, then pairs before single words, then alphabetically, so the order is stable.
 */
export function recurringPatterns(decisions, tests) {
  const titles = new Map(decisions.map((d) => [d.key, d.title]));
  const groups = new Map();
  for (const c of corrections(decisions, tests)) {
    const id = JSON.stringify([c.from, c.to]);
    groups.set(id, [...(groups.get(id) ?? []), c]);
  }
  const patterns = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const counts = new Map();
    for (const c of group) for (const term of titleTerms(titles.get(c.key))) counts.set(term, (counts.get(term) ?? 0) + 1);
    const terms = [...counts]
      .filter(([, n]) => n >= 2)
      .sort(([a, n], [b, m]) => m - n || b.split(' ').length - a.split(' ').length || a.localeCompare(b))
      .map(([term]) => term);
    if (terms.length === 0) continue;
    const tickets = group.map(c => c.key).filter(key => mentions(titles.get(key), terms[0]));
    patterns.push({ from: group[0].from, to: group[0].to, tickets, terms });
  }
  return patterns.sort((a, b) => b.tickets.length - a.tickets.length || a.to.localeCompare(b.to));
}

/** The proposed rule as people read it. Fixed template: no model wrote it. */
export function ruleText(rule) {
  return `Route tickets whose title mentions “${rule.term}” to ${rule.team}.`;
}

const OUTCOME_ORDER = { 'breaks-test': 0, breaks: 1, fixes: 2, agrees: 3 };

/**
 * Apply the rule's wording to every historical decision whose title (as Jira knew it) mentions the term.
 * - fixes: the reference is the rule's team and Jira had chosen another one;
 * - agrees: Jira and the reference already chose the rule's team;
 * - breaks: the rule contradicts the decision recorded in Jira (no shared test on that ticket);
 * - breaks-test: the rule contradicts a shared test, which blocks approval.
 * Tests on tickets outside `decisions` cannot be measured and are listed in `unmeasuredTests`.
 */
export function simulate(rule, decisions, tests) {
  const testOf = new Map(tests.map((t) => [t.key, t]));
  const known = new Set(decisions.map((d) => d.key));
  const examples = [];
  for (const d of decisions) {
    if (!mentions(d.title, rule.term)) continue;
    const test = testOf.get(d.key);
    const reference = referenceOf(d, test);
    let outcome;
    if (reference.team === rule.team) outcome = d.jira === rule.team ? 'agrees' : 'fixes';
    else outcome = reference.source === 'test' ? 'breaks-test' : 'breaks';
    examples.push({ key: d.key, title: d.title, at: d.at, jira: d.jira, reference: reference.team, source: reference.source, outcome });
  }
  examples.sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome] || a.key.localeCompare(b.key, 'en', { numeric: true }));
  const counts = { fixes: 0, agrees: 0, breaks: 0, 'breaks-test': 0 };
  for (const e of examples) counts[e.outcome] += 1;
  const unmeasuredTests = tests.filter((t) => !known.has(t.key)).map((t) => t.key).sort();
  const blockers = [];
  if (examples.length === 0) blockers.push('The rule mentions no ticket in the measured history.');
  if (counts['breaks-test'] > 0) blockers.push(`The rule contradicts ${counts['breaks-test']} shared test${counts['breaks-test'] === 1 ? '' : 's'}.`);
  if (unmeasuredTests.length > 0) blockers.push(`${unmeasuredTests.length} shared test${unmeasuredTests.length === 1 ? ' is' : 's are'} outside the measured history.`);
  return { rule: { ...rule }, text: ruleText(rule), measured: decisions.length, examples, counts, unmeasuredTests, blockers };
}

// ---- active rules: approved rules that recommend a team for a title ----

const newestFirst = (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id);

/**
 * The rule in force for each term: its latest activation, unless that one was paused. An older activation of the
 * same term never comes back, whether the latest replaced it or was paused. Newest first.
 * @param {{term: string, team: string, at: string, id: string, pausedAt?: string}[]} activations
 */
export function currentRules(activations) {
  const latest = new Map();
  for (const a of [...activations].sort(newestFirst)) if (!latest.has(a.term)) latest.set(a.term, a);
  return [...latest.values()].filter((a) => a.pausedAt === undefined).map(({ term, team, at, id }) => ({ term, team, at, id }));
}

/**
 * Where a title goes, with the same literal match as the simulation. The ticket's shared test wins over any rule.
 * Otherwise one matching team routes ('rule'); several teams ('conflict') or a removed component ('unavailable')
 * need a person; no match is 'none'. A team is given only for 'test' and 'rule': nothing is guessed.
 */
export function matchingRules(title, rules) {
  const terms = new Set(titleTerms(title));
  return rules.filter((r) => terms.has(r.term));
}

export function routeTitle({ title, test, rules, teams, matches = matchingRules(title, rules) }) {
  if (test) return { source: 'test', team: test.team, matches };
  const targets = new Set(matches.map((r) => r.team));
  if (targets.size === 0) return { source: 'none', team: null, matches };
  if (targets.size > 1) return { source: 'conflict', team: null, matches };
  const [team] = targets;
  return teams.includes(team) ? { source: 'rule', team, matches } : { source: 'unavailable', team: null, matches };
}

/**
 * Tickets the rule mentions where an active rule on other words would send them elsewhere, with no shared test to
 * settle it. Replacing the same term is not a conflict: the approval supersedes it.
 */
export function conflictingKeys(report, active) {
  const competing = active.filter((r) => r.term !== report.rule.term && r.team !== report.rule.team);
  return report.examples.filter((e) => e.source !== 'test' && matchingRules(e.title, competing).length > 0).map((e) => e.key);
}
