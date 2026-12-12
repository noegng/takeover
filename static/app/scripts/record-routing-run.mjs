// Copies the recorded 7 B routing run (spikes/routing) into the UI: the 49 clean cases of the three main
// components, each with the input the agent saw, the component a person chose, both recorded answers and
// the ticket as it is today. No model runs here. Maintainer only: needs the private spikes/ folder
// (SPIKES_DIR overrides its location). Writes src/routing-run.json. Usage: npm run record:routing-run
import { readFileSync, writeFileSync } from 'node:fs';
import { spikesUrl } from './spikes-dir.mjs';

const read = (path) => JSON.parse(readFileSync(spikesUrl(`routing/${path}`), 'utf8'));
const { cases } = read('data/cases.json');
const run = read('data/run-ab-7b.json');
const repeat = read('data/run-ab-7b-repeat.json');
const { issues } = read('data/kafka-issues.json');

const LABELS = ['streams', 'clients', 'group-coordinator'];
if (JSON.stringify(run.labels) !== JSON.stringify(LABELS)) throw new Error('run-ab-7b.json: unexpected labels');

// Jira writes "+0000"; Date.parse wants "+00:00".
const isoOf = (jiraTime) => new Date(jiraTime.replace(/(\d{2})(\d{2})$/, '$1:$2')).toISOString();

/** The priority when a person chose the component, rewound from today's value, and the first change after it. */
function priorityAround(issue, cutoff) {
  const later = issue.changelog.histories
    .flatMap((h) => h.items.filter((i) => i.field === 'priority').map((i) => ({ at: isoOf(h.created), from: i.fromString, to: i.toString })))
    .filter((change) => Date.parse(change.at) > Date.parse(cutoff))
    .sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  const [next] = later;
  return { atDecision: next ? next.from : issue.fields.priority.name, next: next ? { at: next.at, to: next.to } : null };
}

const answersOf = (results) => new Map(results.map((r) => [r.issueKey, r.answers]));
const recordedAnswers = answersOf(run.results);
const repeatedAnswers = answersOf(repeat.results);

// cases.json holds only tickets whose component field was empty just before the decision (PROTOCOL.md, Correction).
const kept = cases.filter((c) => LABELS.includes(c.component)).map((c) => {
  const answers = recordedAnswers.get(c.issueKey);
  if (!answers) throw new Error(`${c.issueKey}: no recorded answer`);
  const issue = issues.find((i) => i.key === c.issueKey);
  if (!issue) throw new Error(`${c.issueKey}: not in kafka-issues.json`);
  return {
    issueKey: c.issueKey,
    cutoff: c.cutoff,
    jira: c.component,
    input: c.input,
    answers,
    today: {
      summary: issue.fields.summary,
      components: issue.fields.components.map((k) => k.name.trim()),
      status: issue.fields.status.name,
      priority: issue.fields.priority.name,
    },
    // Never sent to the agent (the mask drops priority): it dates the hook, nothing else.
    priority: priorityAround(issue, c.cutoff),
  };
});

const identical = kept.every((c) => JSON.stringify(repeatedAnswers.get(c.issueKey)) === JSON.stringify(c.answers));

const recorded = {
  recordedOn: '2026-12-09',
  source: 'spikes/routing/data/run-ab-7b.json',
  model: 'Qwen2.5-7B-Instruct',
  runtime: 'llama-server on this machine (127.0.0.1)',
  settings: 'temperature 0, seed 42, 16 tokens max',
  repeats: identical ? 'A second pass gave identical answers.' : 'A second pass gave different answers.',
  project: 'KAFKA',
  retrievedOn: '2026-12-09',
  // The incident the line was written for (PROTOCOL.md, step 2).
  incident: 'KAFKA-21298',
  labels: LABELS,
  skills: run.skills,
  cases: kept,
};
writeFileSync(new URL('../src/routing-run.json', import.meta.url), `${JSON.stringify(recorded, null, 1)}\n`);
console.log(`wrote ${kept.length} routing cases to src/routing-run.json`);
