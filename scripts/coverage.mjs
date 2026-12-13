// Protection exercise for the public impact page: if the team protected these Kafka tickets with shared tests
// (each confirming the Jira decision), would versions B and C be blocked, and which regressions would the tests catch?
// Everything is derived from measureImpact()'s `kafka` result; test/coverage.test.mjs checks it against the engine.

/** Does version `c` route the incident like Jira? Its held-out score is its score without the incident. */
const matchesOnIncident = (c) => c.after - c.heldOut.after === 1;

/** Tickets the reader can protect: every regression of B or C, then the incident the instructions were written from. */
export function protectionChoices(kafka) {
  const lost = [...new Set(kafka.candidates.flatMap((c) => c.lost))].filter((k) => k !== kafka.target);
  const byKey = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const regressedIn = (key) => kafka.candidates.filter((c) => c.lost.includes(key)).map((c) => c.id);
  return [
    ...lost.sort(byKey).map((key) => ({ key, incident: false, regressedIn: regressedIn(key) })),
    {
      key: kafka.target,
      incident: true,
      regressedIn: regressedIn(kafka.target),
      matchesJira: Object.fromEntries(kafka.candidates.map((c) => [c.id, matchesOnIncident(c)])),
    },
  ];
}

/**
 * Shared tests on `keys`. A version is blocked as soon as it routes one protected ticket differently from Jira
 * (its conflicts); its regressions are caught when protected, missed otherwise.
 */
export function protectionOutcome(kafka, keys) {
  const known = new Set(protectionChoices(kafka).map((c) => c.key));
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`Not a ticket of the exercise: ${unknown.join(', ')}.`);
  const results = kafka.candidates.map((c) => {
    // Outside the incident, a choice is a ticket A routed like Jira: the version is wrong there only if it regressed.
    const wrong = (k) => (k === kafka.target ? !matchesOnIncident(c) : c.lost.includes(k));
    const conflicts = keys.filter(wrong);
    return { id: c.id, blocked: conflicts.length > 0, conflicts, caught: c.lost.filter((k) => keys.includes(k)), missed: c.lost.filter((k) => !keys.includes(k)) };
  });
  return { tests: keys, results };
}

/** Every subset of `keys`, each in the order of `keys`, the empty one first. */
export function selections(keys) {
  return keys.reduce((subsets, key) => [...subsets, ...subsets.map((s) => [...s, key])], [[]]);
}
