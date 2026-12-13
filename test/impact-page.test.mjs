// Public /impact.html: generated at `npm run build:public` from measureImpact(), never typed by hand.
// These tests keep the page from drifting away from the measure: every figure is read from the data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import './helpers.mjs'; // blocks network access
import { formatImpact, measureImpact } from '../scripts/measure-impact.mjs';
import { renderImpactPage, writeImpactPage } from '../scripts/impact-page.mjs';
import { protectionChoices, protectionOutcome, selections } from '../scripts/coverage.mjs';

const impact = await measureImpact();
const html = renderImpactPage(impact);
const text = html.replace(/<style>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const candidate = (id) => impact.kafka.candidates.find((c) => c.id === id);
const clone = () => structuredClone(impact);

test('the page is a standalone English document with one title and a way back to the demo', () => {
  assert.match(html, /^<!doctype html>\n<html lang="en">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.equal(html.match(/<h1[\s>]/g).length, 1);
  assert.match(html, /<a class="back" href="\.\/" data-back>Back to the demo<\/a>/);
  assert.match(html, /<main id="main">/);
});

test('A, B and C: global and held-out scores, fixes and regressions come from the measure', () => {
  const { kafka } = impact;
  assert.ok(text.includes(`${kafka.active} of ${kafka.total}`), 'active score');
  for (const c of kafka.candidates) {
    assert.ok(text.includes(`${c.after} of ${kafka.total}`), `${c.id} score`);
    assert.ok(text.includes(`${c.heldOut.after} of ${c.heldOut.total}`), `${c.id} held-out score`);
    for (const key of [...c.gained, ...c.lost]) assert.ok(text.includes(key), `${c.id} ${key}`);
  }
  assert.ok(text.includes(`Without ${kafka.target}`));
  assert.deepEqual([candidate('B').after, candidate('C').after], [39, 35]);
});

test('protecting KAFKA-21244 blocks B and C; a test on the incident blocks neither', () => {
  const [demo, onTarget] = impact.kafka.protection;
  const section = html.slice(html.indexOf('id="verdict"'), html.indexOf('id="held-out"'));
  for (const p of [demo, onTarget]) {
    for (const r of p.results) {
      assert.ok(section.includes(`data-test="${p.tests[0]}" data-version="${r.id}"`), `${p.tests[0]} ${r.id}`);
      assert.ok(section.includes(`${r.caughtByTests} of ${r.regressions}`), `${p.tests[0]} ${r.id} caught`);
    }
  }
  assert.equal((section.match(/>Blocked</g) ?? []).length, 2);
  assert.equal((section.match(/>Allowed with a reason</g) ?? []).length, 2);
  assert.match(html, /<h1[^>]*>One test on <span class="key">KAFKA-21244<\/span> blocks version B\.<\/h1>/);
});

test('leak checks, ReactOS, MariaDB and ShopFlow figures are on the page', () => {
  const { leakage } = impact.kafka;
  assert.ok(text.includes(`${leakage.inputAtCutoff} of ${impact.kafka.total}`));
  for (const key of leakage.referenceChangedSince) assert.ok(text.includes(key), key);
  assert.ok(text.includes(`${leakage.activeIfScoredOnToday.matches} of ${impact.kafka.total}`));
  for (const p of impact.projects) {
    assert.ok(text.includes(p.project));
    assert.ok(text.includes(`${p.after} of ${p.total}`), `${p.project} score`);
    assert.ok(text.includes(`${p.heldOut.after} of ${p.heldOut.total}`), `${p.project} held out`);
  }
  for (const r of impact.shop.six) assert.ok(text.includes(`“${r.term}”`), r.term);
  assert.ok(text.includes(impact.shop.counterExample.title));
});

test('non-drift: changing the measure changes the page, so no figure is typed into the markup', () => {
  const changed = clone();
  const b = changed.kafka.candidates.find((c) => c.id === 'B');
  b.after = 41;
  b.lost = ['KAFKA-99999'];
  changed.kafka.protection[0].tests = ['KAFKA-12345'];
  changed.projects[0].after = 99;
  const page = renderImpactPage(changed);
  assert.ok(page.includes('41 of 49'));
  assert.ok(page.includes('KAFKA-99999'));
  assert.ok(page.includes('One test on <span class="key">KAFKA-12345</span>'));
  assert.ok(page.includes('99 of 101'));
  assert.ok(!page.includes('KAFKA-21244</span> blocks'));
});

test('the hero figures say what they count: Jira decisions matched, change from A and tickets regressed', () => {
  const { kafka } = impact;
  const hero = text.slice(0, text.indexOf('routing decisions recorded'));
  assert.ok(hero.includes(`${kafka.active} of ${kafka.total} Jira decisions matched, recorded baseline`), 'A counts decisions');
  assert.ok(hero.includes(`39 of 49 Jira decisions matched, +2 vs A, 1 ticket regressed`), 'B');
  assert.ok(hero.includes(`35 of 49 Jira decisions matched, −2 vs A, 4 tickets regressed`), 'C');
  assert.doesNotMatch(hero, /broken/);
});

test('the verdict title follows the protection result instead of assuming it', () => {
  const changed = clone();
  for (const r of changed.kafka.protection[0].results) r.blocked = false;
  assert.match(renderImpactPage(changed), /<h1[^>]*>One test on <span class="key">KAFKA-21244<\/span> does not block version B\.<\/h1>/);
});

test('limits are the measure\'s own, and no benefit is claimed beyond it', () => {
  const limits = formatImpact(impact).split('\n\n').at(-1).replace(/^Limits: /, '').replace(/\s+/g, ' ');
  assert.ok(text.includes(limits), limits);
  const claims = text.replace(limits, '');
  assert.doesNotMatch(claims, /saved|faster|productiv|hours?\b|minutes?\b|ROI|accura(te|cy) of \d|\d+ ?%/i);
});

test('no remote dependency: every resource is relative and the page loads nothing from another origin', () => {
  assert.doesNotMatch(html, /(src|href)="(https?:)?\/\//i);
  assert.doesNotMatch(html, /url\(["']?(https?:)?\/\//i);
  assert.doesNotMatch(html, /@import|<link rel="stylesheet"/i);
  assert.doesNotMatch(html, /(src|href|url\()["']?\//);
});

test('writeImpactPage writes the rendered page and its body font into the output folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'impact-'));
  try {
    await writeImpactPage(dir);
    assert.equal(await readFile(join(dir, 'impact.html'), 'utf8'), html);
    assert.ok((await stat(join(dir, 'type/geist-latin.woff2'))).size > 1000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('npm run build:public generates impact.html after the Vite build', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['build:public'], /--emptyOutDir && node scripts\/impact-page\.mjs dist\/public$/);
});

test('the replay describes recorded results and keeps the two versions’ regression counts separate', () => {
  assert.doesNotMatch(text, /live today|the live version|of \d+ of C’s/i);
  const changed = clone();
  for (const r of changed.kafka.protection[1].results) r.caughtByTests = 1;
  const page = renderImpactPage(changed);
  assert.doesNotMatch(page, /catches 2 regressions/);
  assert.match(page, /catches 1 of 1 regression in B/);
});

// ---- protection exercise ----

const exercise = html.slice(html.indexOf('<section id="exercise"'), html.indexOf('</section>', html.indexOf('<section id="exercise"')));
const choices = protectionChoices(impact.kafka);
const data = JSON.parse(html.match(/<script type="application\/json" id="exercise-data">([\s\S]*?)<\/script>/)?.[1] ?? '{}');
const plain = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

test('exercise: one checkbox per protectable ticket, the incident set apart from the regressions', () => {
  const boxes = [...exercise.matchAll(/<input type="checkbox" name="protect" value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(boxes, choices.map((c) => c.key));
  for (const c of choices.filter((x) => !x.incident)) {
    assert.match(exercise, new RegExp(`value="${c.key}"[^]*?Regressed in ${c.regressedIn.join(' and ')}`), c.key);
  }
  const incident = exercise.slice(exercise.indexOf(`value="${impact.kafka.target}"`));
  assert.match(incident, /data-incident/);
  assert.match(plain(incident), /Incident the B and C instructions were written from/);
  assert.match(plain(incident), /B routes it like Jira, C routes it like Jira/);
  assert.match(exercise, /<legend>/);
});

test('exercise: every selection is precomputed from the measure, each version reported on its own', () => {
  const all = selections(choices.map((c) => c.key));
  assert.deepEqual(Object.keys(data).sort(), all.map((k) => k.join(' ')).sort());
  for (const keys of all) {
    const entry = data[keys.join(' ')];
    for (const r of protectionOutcome(impact.kafka, keys).results) {
      const start = entry.indexOf(`<div class="version" data-version="${r.id}">`);
      const part = entry.slice(start, entry.indexOf('</div>', start));
      const t = plain(part);
      assert.ok(t.startsWith(`Version ${r.id}`), `${keys} ${r.id} heading`);
      assert.ok(t.includes(r.blocked ? `Blocked by ${r.conflicts.join(', ')}` : 'Allowed'), `${keys} ${r.id} verdict: ${t}`);
      assert.ok(t.includes(`Detected ${r.caught.length} of ${r.caught.length + r.missed.length}`), `${keys} ${r.id} count: ${t}`);
      for (const k of r.caught) assert.ok(t.split('Missed')[0].includes(k), `${keys} ${r.id} caught ${k}`);
      for (const k of r.missed) assert.ok(t.split('Missed')[1].includes(k), `${keys} ${r.id} missed ${k}`);
    }
  }
});

test('exercise without JavaScript: the form stays hidden and a static table shows each ticket protected alone', () => {
  assert.match(exercise, /<form class="exercise" data-exercise hidden/);
  const table = exercise.slice(exercise.indexOf('data-exercise-static'));
  for (const c of choices) {
    const row = table.slice(table.indexOf(`<th scope="row"><code>${c.key}</code>`));
    const end = row.indexOf('</tr>');
    for (const r of protectionOutcome(impact.kafka, [c.key]).results) {
      assert.ok(row.slice(0, end).includes(`data-label="Version ${r.id}"><span>${r.blocked ? '<strong class="mark">Blocked</strong>' : 'Allowed'}`), `${c.key} ${r.id}`);
    }
  }
});

test('exercise script: checking boxes swaps in the outcome of exactly that selection', () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const listeners = {};
  const boxes = choices.map((c) => ({ value: c.key, checked: false }));
  const out = { innerHTML: data[''] };
  const form = {
    hidden: true,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    querySelector: (s) => (s === '[data-outcome]' ? out : null),
    querySelectorAll: (s) => (s === 'input[name="protect"]:checked' ? boxes.filter((b) => b.checked) : []),
  };
  const staticTable = { hidden: false };
  const document = {
    querySelector: (s) => ({ '[data-exercise]': form, '[data-exercise-static]': staticTable })[s] ?? null,
    querySelectorAll: () => [],
    getElementById: (id) => (id === 'exercise-data' ? { textContent: JSON.stringify(data) } : null),
  };
  vm.runInNewContext(script, { document, history: {}, location: {}, URL });
  assert.equal(form.hidden, false);
  assert.equal(staticTable.hidden, true);
  boxes[0].checked = true;
  boxes.at(-1).checked = true;
  listeners.change();
  assert.equal(out.innerHTML, data[`${boxes[0].value} ${boxes.at(-1).value}`]);
  assert.match(exercise, /data-outcome aria-live="polite"/);
  assert.ok(exercise.includes(data['']), 'the output starts on the empty selection');
});

test('counts and labels follow the data: plurals, project names and the C regressions', () => {
  assert.doesNotMatch(text, /A higher score hides them/);
  const changed = clone();
  changed.kafka.leakage.referenceChangedSince = ['KAFKA-1'];
  changed.kafka.leakage.titleEditedSince = ['KAFKA-2'];
  changed.projects[0].project = 'Zephyr';
  const c = changed.kafka.protection[0].results.find((r) => r.id === 'C');
  c.regressions = 1;
  const page = renderImpactPage(changed);
  assert.match(page, /1 ticket changed component/);
  assert.match(page, /1 title was edited/);
  assert.match(page, /Zephyr and MariaDB/);
  assert.match(page, /catches <span class="num">1 of 1<\/span> regression\./);
  assert.match(text, /With a reason, the server approves it\./);
});
