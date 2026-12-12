// Copies the local model run (spikes/local-replay/results.json) into the UI, next to what Jira decided.
// No model runs here. Each case gets: the input both skills saw (mask.mjs on the recorded snapshot),
// the first recorded priority change (from the public history export) and the two recorded decisions.
// Usage: npm run record:local-run
import { readFileSync, writeFileSync } from 'node:fs';
import { maskForDecision } from '../../../src/mask.mjs';

const read = (url) => JSON.parse(readFileSync(url, 'utf8'));
const run = read(new URL('../../../../spikes/local-replay/results.json', import.meta.url));
const samples = read(new URL('../src/samples.json', import.meta.url));

function firstPriorityChange(issueKey) {
  const issue = read(new URL(`../../../../spikes/apache-samples/${issueKey}.json`, import.meta.url));
  for (const history of issue.changelog.histories) {
    const item = history.items.find((i) => i.field === 'priority');
    if (item) return { at: history.created, before: item.fromString, after: item.toString };
  }
  throw new Error(`${issueKey}: no priority change in the export`);
}

const cases = run.results.map(({ issueKey, decisions }) => {
  const sample = samples.find((s) => s.issueKey === issueKey);
  if (!sample) throw new Error(`${issueKey}: not in samples.json`);
  return { issueKey, jira: firstPriorityChange(issueKey), modelInput: maskForDecision(sample.recordedInput), decisions };
});

// Provenance comes from STATUS.md (December 9, 2026); results.json itself does not record it.
const recorded = {
  recordedOn: '2026-12-09',
  source: 'spikes/local-replay/results.json',
  model: 'Qwen2.5-0.5B-Instruct Q4_K_M',
  runtime: 'llama-server on this machine (127.0.0.1)',
  settings: 'temperature 0, seed 42, 32 tokens max',
  repeats: 'Two passes gave identical decisions.',
  // Skill 2 adds one sentence aimed at the exactly-once loss described in this ticket (STATUS.md).
  targetCase: 'KAFKA-21298',
  labels: ['Minor', 'Major', 'Critical', 'Blocker'],
  skills: run.skills,
  cases,
};
writeFileSync(new URL('../src/recorded-run.json', import.meta.url), `${JSON.stringify(recorded, null, 2)}\n`);
console.log(`wrote ${cases.length} recorded cases to src/recorded-run.json`);
