// Records the input snapshots shown in the sample list by running the local replay engine
// (spikes/jira-history, strict mode) on the three public Apache Kafka tickets in spikes/apache-samples.
// No agent runs here: this writes inputs only. Usage: npm run record:samples
import { readFileSync, writeFileSync } from 'node:fs';
import { replayAt } from '../../../../spikes/jira-history/src/replay.mjs';

const dir = new URL('../../../../spikes/apache-samples/', import.meta.url);
// Cutoff = 1 ms before the first recorded priority change (see spikes/apache-samples/README.md).
const cases = [
  { key: 'KAFKA-21505', changeAt: '2026-11-14T22:50:50.977+00:00', before: 'Major' },
  { key: 'KAFKA-21298', changeAt: '2026-10-19T18:07:05.292+00:00', before: 'Major' },
  { key: 'KAFKA-14040', changeAt: '2022-07-03T15:18:02.559+00:00', before: 'Critical' },
];

const samples = cases.map(({ key, changeAt, before }) => {
  const issue = JSON.parse(readFileSync(new URL(`${key}.json`, dir), 'utf8'));
  const cutoff = new Date(Date.parse(changeAt) - 1).toISOString().replace('Z', '+00:00');
  const snapshot = replayAt(issue, cutoff, { strict: true });
  if (snapshot.fields.priority?.name !== before) throw new Error(`${key}: expected priority ${before} at cutoff`);
  return {
    issueKey: key,
    cutoff,
    sourceUrl: `https://issues.apache.org/jira/browse/${key}`,
    recordedInput: snapshot,
  };
});

writeFileSync(new URL('../src/samples.json', import.meta.url), `${JSON.stringify(samples, null, 2)}\n`);
console.log(`wrote ${samples.length} samples to src/samples.json`);
