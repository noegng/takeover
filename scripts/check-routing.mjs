// Node 24, offline. Keep the approved baseline separate from the proposed routes.
import { readFileSync } from 'node:fs';
import { classify } from '../static/app/src/routing.ts';

function byKey(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error('Expected a non-empty JSON array.');
  const index = new Map();
  for (const row of rows) {
    if (typeof row?.key !== 'string' || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(row.key))
      throw Error('Expected a Jira issue key on every row.');
    if (index.has(row.key)) throw Error('Duplicate issue key: ' + row.key);
    index.set(row.key, row);
  }
  return index;
}

function team(value, key) {
  if (typeof value !== 'string' || !value || value.trim() !== value || /[\x00-\x1f]|[.!]$/.test(value))
    throw Error('Expected one canonical team label for ' + key);
  return value.toLowerCase();
}

export function checkRouting(baseline, candidate) {
  const tests = byKey(baseline);
  const proposed = byKey(candidate);
  if (tests.size !== proposed.size) throw Error('Replay must cover exactly the baseline tickets.');
  const cases = baseline.map(({ key, expected, active, protect }) => {
    if (typeof protect !== 'boolean') throw Error('Expected boolean protect for ' + key);
    if (!proposed.has(key)) throw Error('Missing prediction for ' + key);
    return { issueKey: key, jira: team(expected, key), answers: [team(active, key), team(proposed.get(key).team, key)] };
  });
  const labels = [...new Set(cases.flatMap(c => [c.jira, ...c.answers]))];
  const { moves, score } = classify(cases, labels, '');
  const keys = predicate => moves.filter(predicate).map(m => m.issueKey);
  const regressions = keys(m => m.kind === 'regressed');
  const failedTests = keys(m => tests.get(m.issueKey).protect && m.to !== m.jira);
  return {
    verdict: regressions.length || failedTests.length ? 'BLOCKED' : 'PASS',
    score, regressions, failedTests, changed: keys(m => m.from !== m.to),
  };
}

async function run(args) {
  if (args.length === 1 && args[0] === '--kafka') {
    const { recordedRouting: { cases } } = await import('../static/app/src/routing-data.ts');
    return checkRouting(
      cases.map(c => ({ key: c.issueKey, expected: c.jira, active: c.answers[0], protect: false })),
      cases.map(c => ({ key: c.issueKey, team: c.answers[1] })),
    );
  }
  if (args.length !== 2) throw Error('Usage: node scripts/check-routing.mjs baseline.json candidate.json | --kafka');
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  return checkRouting(read(args[0]), read(args[1]));
}

if (import.meta.main) {
  try {
    const result = await run(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.verdict === 'PASS' ? 0 : 1;
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON input.' : error.message);
    process.exitCode = 2;
  }
}
