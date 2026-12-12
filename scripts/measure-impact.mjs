#!/usr/bin/env node
// Impact measure, offline and deterministic. Reads recorded model answers through the app's own decision engine
// (static/app/src/decision.ts, routing.ts) and runs the ShopFlow counter-example through the real `project`
// resolver with an in-memory Jira and store. No model call, no network, no fixture is modified.
// Usage: node scripts/measure-impact.mjs [--json]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { correct, decide, evaluate, initialState, recordedVersion } from '../static/app/src/decision.ts';
import { otherExperiments } from '../static/app/src/experiments.ts';
import { recordedRouting as rec } from '../static/app/src/routing-data.ts';
import { classify } from '../static/app/src/routing.ts';
import { shopProject } from '../static/app/scripts/shop.mjs';

const byKey = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const sorted = (keys) => [...keys].sort(byKey);
const without = (keys, key) => sorted(keys.filter((k) => k !== key));

// ---- Kafka: 49 recorded decisions, versions A (active), B and C ----

function kafkaCandidate(id, target) {
  const version = recordedVersion(id);
  const active = recordedVersion('A');
  const r = evaluate(initialState(), version);
  const jira = rec.cases.find((c) => c.issueKey === target).jira;
  const right = (v) => (v.answers[target] === jira ? 1 : 0);
  return {
    id,
    after: r.after,
    gained: sorted(r.gained),
    lost: sorted(r.lost),
    // The line was written after reading the target ticket: scoring it there is in-sample.
    heldOut: { total: r.total - 1, before: r.before - right(active), after: r.after - right(version), gained: without(r.gained, target), lost: without(r.lost, target) },
  };
}

/** Shared tests that confirm Jira on `keys`; each candidate is judged and submitted for approval with a reason. */
function protection(keys) {
  const confirm = (s, issueKey) => {
    const team = rec.cases.find((c) => c.issueKey === issueKey).jira;
    return correct(s, { issueKey, team, reason: 'Confirmed by the team.' });
  };
  const state = keys.reduce(confirm, initialState());
  const results = ['B', 'C'].map((id) => {
    const version = recordedVersion(id);
    const { lost, conflicts } = evaluate(state, version);
    let blocked = false;
    try {
      decide(state, version, 'approve', 'Accepting the listed losses.', '2026-12-12T00:00:00.000Z');
    } catch {
      blocked = true;
    }
    return { id, regressions: lost.length, caughtByTests: conflicts.filter((k) => lost.includes(k)).length, blocked };
  });
  return { tests: sorted(keys), results };
}

function leakage() {
  const active = recordedVersion('A');
  const fields = [...new Set(rec.cases.flatMap((c) => Object.keys(c.input)))].sort();
  const changed = rec.cases.filter((c) => c.today.components.length !== 1 || c.today.components[0] !== c.jira);
  const onToday = rec.cases.filter((c) => c.today.components.includes(active.answers[c.issueKey]));
  return {
    inputFields: fields,
    inputAtCutoff: rec.cases.filter((c) => Date.parse(c.input.asOf) === Date.parse(c.cutoff)).length,
    referenceChangedSince: sorted(changed.map((c) => c.issueKey)),
    titleEditedSince: sorted(rec.cases.filter((c) => c.today.summary !== c.input.summary).map((c) => c.issueKey)),
    // What the score would be with today's components as the reference: the leak this measure avoids.
    activeIfScoredOnToday: {
      matches: onToday.length,
      credited: sorted(onToday.filter((c) => active.answers[c.issueKey] !== c.jira).map((c) => c.issueKey)),
    },
  };
}

function measureKafka() {
  const target = rec.incident;
  return {
    total: rec.cases.length,
    active: evaluate(initialState(), recordedVersion('B')).before,
    target,
    model: rec.model,
    candidates: ['B', 'C'].map((id) => kafkaCandidate(id, target)),
    leakage: leakage(),
    protection: [protection(['KAFKA-21244']), protection([target])],
  };
}

// ---- ReactOS and MariaDB: the same measure on two other recorded projects ----

const runs = new URL('../static/app/fixtures/provenance/routing-projects/runs/', import.meta.url);

function measureProject({ project, incident }) {
  const slug = project === 'ReactOS' ? 'reactos-core' : 'mariadb-mdev';
  const run = JSON.parse(readFileSync(new URL(`${slug}-ab-1.json`, runs), 'utf8'));
  const cases = run.results.map((r) => ({ issueKey: r.issueKey, jira: r.human, answers: r.answers }));
  const score = (list) => {
    const { score: { total, matches: [before, after] }, moves } = classify(list, run.labels, incident);
    const keys = (kind) => sorted(moves.filter((m) => m.kind === kind).map((m) => m.issueKey));
    return { total, before, after, gained: keys('fixed'), lost: keys('regressed') };
  };
  return { project, incident, ...score(cases), heldOut: score(cases.filter((c) => c.issueKey !== incident)) };
}

// ---- ShopFlow: six fictional tickets and one synthetic counter-example ----

const shopCsv = readFileSync(new URL('../static/app/fixtures/shop-demo.csv', import.meta.url), 'utf8').trim();
const EXTRA = { title: 'Database transaction deadlocks during cart cleanup', team: 'Checkout' };

async function protect(call, key, team) {
  const { decisions } = await call({ op: 'routing' });
  const { revision } = decisions.find((d) => d.key === key);
  const result = await call({ op: 'save', key, team, revision, reason: 'Team decision for the measure.' });
  if (!result.ok) throw new Error(`${key}: ${result.error}`);
}

/** The demo's three shared tests: SHOP-1 confirmed, SHOP-2 and SHOP-3 corrected from Checkout to Payments. */
async function demoShop(csv) {
  const call = shopProject(csv);
  await protect(call, 'SHOP-1', 'Notifications');
  await protect(call, 'SHOP-2', 'Payments');
  await protect(call, 'SHOP-3', 'Payments');
  return call;
}

async function approve(call, rule, reason) {
  const { revision } = await call({ op: 'simulate', rule });
  return call({ op: 'decide', choice: 'approve', rule, revision, reason });
}

async function measureShop() {
  const proposed = (await (await demoShop(shopCsv))({ op: 'routing' })).patterns;
  const sources = new Set(proposed.flatMap((p) => p.tickets));
  const six = [];
  for (const term of proposed[0].terms) {
    const call = await demoShop(shopCsv);
    const rule = { term, team: 'Payments' };
    const { report } = await call({ op: 'simulate', rule });
    const inSample = report.examples.filter((e) => sources.has(e.key));
    const heldOut = { fixes: 0, agrees: 0, breaks: 0, 'breaks-test': 0 };
    for (const e of report.examples) if (!sources.has(e.key)) heldOut[e.outcome] += 1;
    const decision = await approve(call, rule, 'Measured on the project history.');
    six.push({ term, counts: report.counts, inSample: sorted(inSample.map((e) => e.key)), heldOut, approved: decision.ok === true, error: decision.ok ? null : decision.error });
  }

  const rule = { term: 'transaction', team: 'Payments' };
  const sevenCsv = `${shopCsv}\n${EXTRA.title},${EXTRA.team},Synthetic counter-example.`;
  const call = await demoShop(sevenCsv);
  const unprotected = {
    counts: (await call({ op: 'simulate', rule })).report.counts,
    withoutReason: (await approve(call, rule, '')).error,
    // On a separate copy: an approval here would change the state the protected case is measured on.
    withReason: (await approve(await demoShop(sevenCsv), rule, 'Synthetic exception.')).ok === true,
  };
  await protect(call, 'SHOP-7', EXTRA.team);
  const blocked = await approve(call, rule, 'Synthetic exception.');
  return {
    proposedTerms: proposed[0].terms,
    six,
    counterExample: { key: 'SHOP-7', ...EXTRA, unprotected, protected: { counts: (await call({ op: 'simulate', rule })).report.counts, error: blocked.error } },
  };
}

export async function measureImpact() {
  return { kafka: measureKafka(), projects: otherExperiments.map(measureProject), shop: await measureShop() };
}

// ---- report text ----

const signed = (n) => (n > 0 ? `+${n}` : String(n));
const list = (keys) => (keys.length ? keys.join(', ') : 'none');

export function formatImpact({ kafka, projects, shop }) {
  const lines = [
    'IMPACT MEASURE (offline, recorded answers, no model call)',
    '',
    `Apache Kafka: ${kafka.total} routing decisions recorded in Jira; answers of ${kafka.model}, version A active.`,
  ];
  for (const c of kafka.candidates) {
    const h = c.heldOut;
    lines.push(
      `  ${c.id}: ${kafka.active} → ${c.after} of ${kafka.total} (${signed(c.after - kafka.active)}). Fixed: ${list(c.gained)}. Broke: ${list(c.lost)}.`,
      `     Without ${kafka.target}, the ticket the line was written for: ${h.before} → ${h.after} of ${h.total} (${signed(h.after - h.before)}).`,
    );
  }
  lines.push('', '  Shared tests (references confirmed by the team) against the replay of all tickets:');
  for (const p of kafka.protection) {
    lines.push(`    Test on ${list(p.tests)}:`);
    for (const r of p.results) lines.push(`      ${r.id}: ${r.caughtByTests} of ${r.regressions} regression(s) caught by a test, the replay lists all ${r.regressions}; approval ${r.blocked ? 'blocked' : 'allowed with a reason'}.`);
  }
  const l = kafka.leakage;
  lines.push(
    '',
    `  Leak checks: the model saw ${l.inputFields.join(', ')} only, as of 1 ms before the decision (${l.inputAtCutoff}/${kafka.total}).`,
    `    Reference = component chosen at the decision. Since then, ${l.referenceChangedSince.length} tickets changed components (${list(l.referenceChangedSince)}) and ${l.titleEditedSince.length} titles were edited.`,
    `    Scored on today's components instead, A would get ${l.activeIfScoredOnToday.matches}, crediting ${list(l.activeIfScoredOnToday.credited)} it got wrong at the time.`,
    '',
    'Same measure on two other recorded projects (incident left out in the held-out line):',
  );
  for (const p of projects) {
    lines.push(`  ${p.project}: ${p.before} → ${p.after} of ${p.total}, ${p.gained.length} fixed, ${p.lost.length} broken. Held out: ${p.heldOut.before} → ${p.heldOut.after} of ${p.heldOut.total}, ${p.heldOut.lost.length} broken.`);
  }
  lines.push('', `ShopFlow (six fictional tickets, three shared tests). Terms proposed from the corrections: ${shop.proposedTerms.join(', ')}.`);
  for (const r of shop.six) {
    const c = r.counts;
    lines.push(`  "${r.term}" → Payments: ${c.fixes} fixed (${list(r.inSample)}, the corrections it was read from), ${c.agrees} agreed, ${c.breaks} broken, ${c['breaks-test']} against a shared test. ${r.approved ? 'Approved.' : `Refused: ${r.error}`}`);
    lines.push(`     Held out from its own source tickets: ${r.heldOut.fixes} fixed, ${r.heldOut.agrees} agreed, ${r.heldOut.breaks + r.heldOut['breaks-test']} broken.`);
  }
  const x = shop.counterExample;
  lines.push(
    `  Counter-example ${x.key} "${x.title}" (${x.team}, synthetic): "transaction" now breaks ${x.unprotected.counts.breaks}.`,
    `     Without a reason: ${x.unprotected.withoutReason} With a reason: ${x.unprotected.withReason ? 'approved' : 'refused'}.`,
    `     Once ${x.key} is a shared test: ${x.protected.error}`,
    '',
    'Limits: small samples, one 7 B local model, Jira decisions as references (they can be wrong), prompt lines and',
    'incidents chosen after reading the data, ShopFlow is fictional. No time saved was measured.',
  );
  return lines.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const impact = await measureImpact();
  console.log(process.argv.includes('--json') ? JSON.stringify(impact, null, 2) : formatImpact(impact));
}
