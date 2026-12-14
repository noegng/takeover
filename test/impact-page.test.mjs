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
import { recordedRouting } from '../static/app/src/routing-data.ts';
import { recordedVersion } from '../static/app/src/decision.ts';

const impact = await measureImpact();
const html = renderImpactPage(impact);
const text = html.replace(/<style>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const candidate = (id) => impact.kafka.candidates.find((c) => c.id === id);
const flat = (h) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const visible = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const sectionOf = (id) => html.slice(html.indexOf(`<section id="${id}"`), html.indexOf('</section>', html.indexOf(`<section id="${id}"`)));
// The recorded replay, read independently of the page: title the model saw, Jira decision, answer of each version.
const tickets = Object.fromEntries(recordedRouting.cases.map((c) => [c.issueKey, {
  title: c.input.summary.trim(), jira: c.jira, answers: Object.fromEntries(['A', 'B', 'C'].map((id) => [id, recordedVersion(id).answers[c.issueKey]])),
}]));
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
  const section = sectionOf('verdict');
  for (const p of [demo, onTarget]) {
    for (const r of p.results) {
      assert.ok(section.includes(`data-test="${p.tests[0]}" data-version="${r.id}"`), `${p.tests[0]} ${r.id}`);
      assert.ok(section.includes(`${r.caughtByTests} of ${r.regressions}`), `${p.tests[0]} ${r.id} caught`);
    }
  }
  assert.equal((section.match(/>Blocked</g) ?? []).length, 2);
  assert.equal((section.match(/>Allowed with a reason</g) ?? []).length, 2);
  assert.match(section, /<h2 id="verdict-h">A shared test on <span class="key">KAFKA-21244<\/span> blocks B and C<\/h2>/);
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
  const page = renderImpactPage(changed, { ...tickets, 'KAFKA-99999': { title: 'Invented ticket', jira: 'core', answers: { A: 'core', B: 'clients', C: 'core' } } });
  assert.ok(page.includes('41 of 49'));
  assert.ok(page.includes('KAFKA-99999'));
  assert.ok(page.includes('Invented ticket'));
  assert.ok(page.includes('A shared test on <span class="key">KAFKA-12345</span>'));
  assert.ok(page.includes('99 of 101'));
  assert.ok(!page.includes('KAFKA-21244</span> blocks'));
});

test('the hero figures say what they count: Jira decisions matched, change from A and tickets regressed', () => {
  const { kafka } = impact;
  const hero = text.slice(0, text.indexOf('routing decisions recorded'));
  assert.ok(hero.includes(`${kafka.active} of ${kafka.total} Jira decisions matched, recorded baseline`), 'A counts decisions');
  assert.ok(hero.includes(`39 of 49 Jira decisions matched, +2 vs A, 1 ticket regressed: KAFKA-21244`), 'B');
  assert.ok(hero.includes(`35 of 49 Jira decisions matched, −2 vs A, 4 tickets regressed`), 'C');
  assert.ok(flat(html.slice(0, html.indexOf('<p class="source">'))).includes('4 tickets regressed: KAFKA-20843, KAFKA-20875, KAFKA-20876, KAFKA-21244'), 'C keys');
  assert.equal(html.match(/<div class="figure">/g).length, 3, 'check-public counts three .figure .num');
  assert.equal(html.match(/<div class="figure">[^]*?<span class="num">/g).length, 3);
  assert.doesNotMatch(hero, /broken/);
});

test('the verdict title follows the protection result instead of assuming it', () => {
  const changed = clone();
  for (const r of changed.kafka.protection[0].results) r.blocked = false;
  assert.match(renderImpactPage(changed), /<h2 id="verdict-h">A shared test on <span class="key">KAFKA-21244<\/span> allows B and C<\/h2>/);
  changed.kafka.protection[0].results[0].blocked = true;
  assert.match(renderImpactPage(changed), /<h2 id="verdict-h">A shared test on <span class="key">KAFKA-21244<\/span> blocks B and allows C<\/h2>/);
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

// ---- opening: the question, then the full replay, then what blocks approval ----

test('the page opens on the question every change answers, rule or agent version', () => {
  const question = 'Which past routing decisions would this change break?';
  assert.match(html, new RegExp(`<h1 id="title">${question.replace('?', '\\?')}</h1>`));
  assert.match(html, new RegExp(`<title>${question.replace('?', '\\?')} · Takeover</title>`));
  const lead = visible(html.slice(html.indexOf('<p class="lead">'), html.indexOf('</p>', html.indexOf('<p class="lead">'))));
  assert.match(lead, /rule/);
  assert.match(lead, /version/);
});

test('every B and C regression, with its ticket key, comes before any word on shared tests or approval', () => {
  const opening = visible(html.slice(html.indexOf('<main'), html.indexOf('<section id="verdict"')));
  for (const c of impact.kafka.candidates) for (const key of c.lost) assert.ok(opening.includes(key), `${c.id} ${key}`);
  assert.doesNotMatch(opening, /shared test|block|approv/i);
  assert.ok(html.indexOf('<section id="regressions"') < html.indexOf('<section id="verdict"'));
});

test('the full replay shows once each ticket B or C changed: title, Jira decision and each version’s answer', () => {
  const section = sectionOf('regressions');
  assert.doesNotMatch(html, /id="compare"/, 'no second table repeating the same tickets');
  const changed = [...new Set(impact.kafka.candidates.flatMap((c) => [...c.gained, ...c.lost]))];
  assert.equal(section.match(/<tr data-ticket=/g).length, changed.length);
  for (const key of changed) {
    assert.equal(section.split(`<tr data-ticket="${key}"`).length, 2, `${key} once`);
    const row = visible(section.slice(section.indexOf(`<tr data-ticket="${key}"`), section.indexOf('</tr>', section.indexOf(`<tr data-ticket="${key}"`))));
    const t = tickets[key];
    assert.ok(row.includes(t.title), `${key} title`);
    assert.ok(row.includes(t.jira), `${key} Jira`);
    for (const id of ['A', 'B', 'C']) assert.ok(row.includes(t.answers[id]), `${key} ${id}`);
    for (const c of impact.kafka.candidates) {
      const state = c.lost.includes(key) ? 'Regressed' : c.gained.includes(key) ? 'Fixed' : null;
      const html = section.slice(section.indexOf(`<tr data-ticket="${key}"`));
      const cellOf = flat(html.slice(html.indexOf(`data-label="Version ${c.id}"`), html.indexOf('</td>', html.indexOf(`data-label="Version ${c.id}"`))));
      assert.ok(cellOf.includes(state ? `${t.answers[c.id]} ${state}` : t.answers[c.id]), `${key} ${c.id}: ${cellOf}`);
    }
  }
});

test('one ShopFlow story: the opening points to its single section instead of retelling it', () => {
  const opening = html.slice(html.indexOf('<main'), html.indexOf('<section id="regressions"'));
  assert.equal(opening.match(/ShopFlow/g).length, 1);
  assert.match(opening, /<a href="#shopflow">/);
  assert.equal(html.match(/<section id="shopflow"/g).length, 1);
});

test('the regressions a shared test misses are explained ticket by ticket, from the data', () => {
  const [protect] = impact.kafka.protection;
  const section = sectionOf('verdict');
  const check = (page, kafka, data) => {
    const start = page.indexOf('<section id="verdict"');
    const verdict = page.slice(start, page.indexOf('</section>', start));
    for (const r of protectionOutcome(kafka, kafka.protection[0].tests).results) {
      const start = verdict.indexOf(`data-missed="${r.id}"`);
      if (!r.missed.length) { assert.equal(start, -1, `${r.id} has nothing missed`); continue; }
      const block = visible(verdict.slice(start, verdict.indexOf('</div>', start)));
      for (const key of r.missed) {
        const t = data[key];
        assert.ok(block.includes(`${key} “${t.title}”: people chose ${t.jira}, A routed it to ${t.answers.A}, ${r.id} routes it to ${t.answers[r.id]}`), `${r.id} ${key}: ${block}`);
      }
      for (const key of r.caught) assert.ok(!block.includes(`${key} “`), `${key} is caught, not missed`);
    }
  };
  check(html, impact.kafka, tickets);
  assert.match(visible(section), /C .*catches 1 of 4 regressions/);
  assert.ok(section.includes('data-missed="C"') && !section.includes('data-missed="B"'));
  assert.ok(visible(section).includes(`The test on ${protect.tests[0]} blocks C. The replay reveals 3 more regressions outside that test.`));
  assert.doesNotMatch(visible(section), /would pass the test/);
  const changed = clone();
  const c = changed.kafka.candidates.find((x) => x.id === 'C');
  c.lost = ['KAFKA-20875', 'KAFKA-21244'];
  check(renderImpactPage(changed), changed.kafka, tickets);
  assert.ok(!renderImpactPage(changed).includes('KAFKA-20843 “'));
});

test('a ticket missing from the recorded replay stops the build instead of showing a blank row', () => {
  const changed = clone();
  changed.kafka.candidates[0].lost = ['KAFKA-99999'];
  assert.throws(() => renderImpactPage(changed), /KAFKA-99999/);
});

// ---- reading order: the answer, then the proof, then the method behind it ----

const closed = (h) => h.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, ' ');
const order = ['regressions', 'verdict', 'exercise', 'held-out', 'leaks', 'projects', 'shopflow', 'limits'];

test('sections run from the changed tickets to what stops them, the exercise, the method checks, then the limits', () => {
  const at = order.map((id) => html.indexOf(`<section id="${id}"`));
  assert.ok(at.every((i) => i > 0), `every section exists: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
});

test('a keyboard-reachable contents list after the figures jumps to each part of the page', () => {
  const nav = html.slice(html.indexOf('<nav class="contents"'), html.indexOf('</nav>', html.indexOf('<nav class="contents"')));
  assert.match(nav, /aria-label="On this page"/);
  const links = [...nav.matchAll(/<a href="#([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual(links, ['regressions', 'verdict', 'exercise', 'method', 'limits']);
  for (const id of links) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.ok(html.indexOf('<nav class="contents"') > html.indexOf('<dl class="figures">'));
  assert.ok(html.indexOf('<nav class="contents"') < html.indexOf('<section id="regressions"'));
});

test('the opening stays short: a lead under 50 words', () => {
  const lead = visible(html.slice(html.indexOf('<p class="lead">'), html.indexOf('</p>', html.indexOf('<p class="lead">')))).trim();
  assert.ok(lead.split(' ').length < 50, `${lead.split(' ').length} words: ${lead}`);
});

test('proofs stay open: the changed tickets, the exercise, its fallback table and the limits are never folded', () => {
  for (const id of ['regressions', 'exercise', 'limits']) assert.doesNotMatch(sectionOf(id), /<details/, id);
  assert.doesNotMatch(html, /<details[^>]* open/, 'folded parts start closed');
});

test('method details fold natively, each section keeping its finding in view', () => {
  for (const id of ['verdict', 'held-out', 'shopflow']) {
    const section = sectionOf(id);
    assert.match(section, /<details>\s*<summary>[^<]+<\/summary>/, id);
  }
  // Held out: both scores readable without opening anything.
  const held = visible(closed(sectionOf('held-out')));
  for (const c of impact.kafka.candidates) assert.ok(held.includes(`${c.heldOut.before} → ${c.heldOut.after} of ${c.heldOut.total}`), `${c.id}: ${held}`);
  // Verdict: the summary of what the test misses stays visible, the ticket-by-ticket list folds.
  const verdict = visible(closed(sectionOf('verdict')));
  assert.ok(verdict.includes('The replay reveals 3 more regressions outside that test.'), verdict);
  for (const key of ['KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876']) assert.ok(!verdict.includes(tickets[key].title), `${key} title not repeated in view`);
  // ShopFlow: the server outcome of every rule stays visible.
  const shop = visible(closed(sectionOf('shopflow')));
  const refused = impact.shop.six.filter((r) => !r.approved).length;
  assert.ok(shop.includes(`${impact.shop.six.length - refused} approved, ${refused} refused`), shop);
});

test('the method checks sit under one heading the contents list can reach', () => {
  const at = html.indexOf('id="method"');
  assert.ok(at > html.indexOf('<section id="exercise"') && at < html.indexOf('<section id="held-out"'));
});

test('on a phone the contents list gives each part a larger target in a compact two-column grid that cannot overflow', () => {
  const at = html.indexOf('@media (max-width:640px){');
  const mobile = html.slice(at, html.indexOf('\n}', at));
  assert.match(mobile, /\.contents ol\{[^}]*display:grid[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  const link = mobile.match(/\.contents a\{([^}]*)\}/)?.[1] ?? '';
  const height = Number(link.match(/min-height:(\d+)px/)?.[1]);
  assert.ok(height >= 48, `phone targets ${height}px`);
  assert.match(link, /width:100%/, 'the whole cell is the target');
  assert.match(link, /min-width:0/, 'long labels wrap inside the cell');
  assert.match(mobile, /\.contents li:last-child:nth-child\(odd\)\{grid-column:1\/-1\}/, 'an odd last part fills its row');
});
