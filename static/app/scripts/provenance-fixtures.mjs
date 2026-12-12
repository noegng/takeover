// Builds the provenance fixtures read by four tests (comparison, decision, experiments, routing-run).
// Each fixture is a trimmed copy of one private source file in the maintainer's spikes/ folder: same JSON shape,
// only the fields those tests read, no author, comment, description or rendered field. Ticket titles fed to the
// model are kept as a SHA-256 digest only. fixtures/provenance/sources.json records the SHA-256 of every source,
// so whoever holds spikes/ can check that the fixtures came from it.
//
// Usage (maintainer only, needs spikes/):
//   node scripts/provenance-fixtures.mjs           rewrite fixtures/provenance/ from spikes/
//   node scripts/provenance-fixtures.mjs --check   exit 1 if the committed fixtures differ from spikes/
// SPIKES_DIR overrides the default location (the folder next to the repository checkout).
// Writes only inside static/app/fixtures/provenance/.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spikesUrl } from './spikes-dir.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const out = join(app, 'fixtures/provenance');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
/** Same digest as the tests compute: flat object, keys sorted. */
const inputDigest = (input) => sha256(JSON.stringify(input, Object.keys(input).sort()));

const priorityOnly = (changelog) => ({
  histories: changelog.histories
    .map((h) => ({ created: h.created, items: h.items.filter((i) => i.field === 'priority').map(({ field, fromString, toString }) => ({ field, fromString, toString })) }))
    .filter((h) => h.items.length > 0),
});
const answersOnly = ({ skills, labels, results }) => ({ skills, labels, results: results.map(({ issueKey, answers }) => ({ issueKey, answers })) });
const withHuman = ({ labels, results }) => ({ labels, results: results.map(({ issueKey, human, answers }) => ({ issueKey, human, answers })) });

/** Source path under spikes/ → projection kept in the fixture. */
function projections(read) {
  const routingKeys = new Set(read('routing/data/cases.json').cases.map((c) => c.issueKey));
  const p = {
    'routing/data/cases.json': ({ cases }) => ({
      cases: cases.map(({ issueKey, cutoff, component, input }) => ({ issueKey, cutoff, component, inputSha256: inputDigest(input) })),
    }),
    'routing/data/run-ab-7b.json': answersOnly,
    'routing/data/run-ab-7b-repeat.json': ({ results }) => ({ results: results.map(({ issueKey, answers }) => ({ issueKey, answers })) }),
    'routing/data/run-ac-7b.json': answersOnly,
    'routing/skill-ac.json': ({ skills }) => ({ skills }),
    // Only the issues of the routing cases, and only the fields routing-run.test.ts compares.
    'routing/data/kafka-issues.json': ({ issues }) => ({
      issues: issues.filter((i) => routingKeys.has(i.key)).map((i) => ({
        key: i.key,
        fields: { components: i.fields.components.map(({ name }) => ({ name })), status: { name: i.fields.status.name }, priority: { name: i.fields.priority.name } },
        changelog: priorityOnly(i.changelog),
      })),
    }),
    'local-replay/results.json': ({ skills, results }) => ({ skills, results }),
  };
  for (const key of ['KAFKA-21505', 'KAFKA-21298', 'KAFKA-14040']) p[`apache-samples/${key}.json`] = (i) => ({ key: i.key, changelog: priorityOnly(i.changelog) });
  for (const slug of ['reactos-core', 'mariadb-mdev']) for (const pass of [1, 2]) p[`routing-projects/runs/${slug}-ab-${pass}.json`] = withHuman;
  return p;
}

function build() {
  const raw = (path) => readFileSync(spikesUrl(path));
  const read = (path) => JSON.parse(raw(path).toString('utf8'));
  const files = {};
  const sources = {};
  for (const [path, project] of Object.entries(projections(read))) {
    files[path] = `${JSON.stringify(project(read(path)), null, 1)}\n`;
    sources[`spikes/${path}`] = { sha256: sha256(raw(path)), fixtureSha256: sha256(files[path]) };
  }
  files['sources.json'] = `${JSON.stringify({ note: 'SHA-256 of each private source file and of the fixture trimmed from it (scripts/provenance-fixtures.mjs).', sources }, null, 1)}\n`;
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const files = build();
  const stale = [];
  for (const [path, body] of Object.entries(files)) {
    const target = join(out, path);
    if (check) {
      if (!existsSync(target) || readFileSync(target, 'utf8') !== body) stale.push(path);
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body);
    }
  }
  if (check && stale.length) {
    console.error(`fixtures differ from spikes/: ${stale.join(', ')}`);
    process.exit(1);
  }
  console.log(check ? `${Object.keys(files).length} fixtures match spikes/` : `wrote ${Object.keys(files).length} files to fixtures/provenance/`);
}
