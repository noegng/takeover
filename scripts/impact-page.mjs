#!/usr/bin/env node
// Public /impact.html for the jury, generated from measureImpact() at `npm run build:public`.
// Every figure, ticket key and limit is read from the measure; nothing on the page is typed by hand.
// Usage: node scripts/impact-page.mjs <outDir>   (writes <outDir>/impact.html and its body font)
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protectionChoices, protectionOutcome, selections } from './coverage.mjs';
import { formatImpact, measureImpact } from './measure-impact.mjs';
import { recordedVersion } from '../static/app/src/decision.ts';
import { recordedRouting } from '../static/app/src/routing-data.ts';

const question = 'Which past routing decisions would this change break?';

/** Each recorded Kafka ticket: the title the model saw, the Jira decision and the answer of A, B and C. */
export function recordedTickets() {
  const answers = Object.fromEntries(['A', 'B', 'C'].map((id) => [id, recordedVersion(id).answers]));
  return Object.fromEntries(recordedRouting.cases.map((c) => [c.issueKey, {
    title: c.input.summary.trim(),
    jira: c.jira,
    answers: Object.fromEntries(Object.entries(answers).map(([id, a]) => [id, a[c.issueKey]])),
  }]));
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const of = (n, total) => `${n} of ${total}`;
const plural = (n, one, many) => (n === 1 ? one : many);
const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const keys = (list) => (list.length ? list.map((k) => `<code>${esc(k)}</code>`).join(', ') : 'none');
const cell = (label, html, cls = '') => `<td data-label="${esc(label)}"${cls ? ` class="${cls}"` : ''}><span>${html}</span></td>`;
const table = (caption, heads, rows) => `<div class="table"><table>
<caption class="visually-hidden">${esc(caption)}</caption>
<thead><tr>${heads.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.join('\n')}</tbody>
</table></div>`;

function hero(kafka) {
  const figure = (name, score, note) => `<div class="figure"><dt>${name}</dt><dd><span class="num">${of(score, kafka.total)}</span> Jira decisions matched, ${note}</dd></div>`;
  const regressed = (c) => `${c.lost.length} ${plural(c.lost.length, 'ticket', 'tickets')} regressed${c.lost.length ? `: ${keys(c.lost)}` : ''}`;
  return `<section class="hero" aria-labelledby="title">
<h1 id="title">${esc(question)}</h1>
<p class="lead">A change can be a routing rule, like the <a href="#shopflow">ShopFlow demo</a>, or a new version of an agent’s instructions. Takeover replays it on decisions people made in Jira and names every ticket it would now route differently. Here, ${and(kafka.candidates.map((c) => esc(c.id)))} revise version A:</p>
<dl class="figures">
${figure('Version A', kafka.active, 'recorded baseline')}
${kafka.candidates.map((c) => figure(`Version ${esc(c.id)}`, c.after, `${signed(c.after - kafka.active)} vs A, ${regressed(c)}`)).join('\n')}
</dl>
<p class="source">${kafka.total} routing decisions recorded in Apache Kafka’s public Jira, answers of <code>${esc(kafka.model)}</code> recorded once and replayed offline. No model runs on this page.</p>
<nav class="contents" aria-label="On this page"><ol>
<li><a href="#regressions">Changed tickets</a></li>
<li><a href="#verdict">What stops a version</a></li>
<li><a href="#exercise">Try it</a></li>
<li><a href="#method">How far it holds</a></li>
<li><a href="#limits">Limits</a></li>
</ol></nav>
</section>`;
}

/** Ticket of the recorded replay; a key the replay does not hold is a broken measure, not a blank row. */
function ticket(tickets, key) {
  if (!tickets[key]) throw new Error(`${key} is not in the recorded replay.`);
  return tickets[key];
}

function regressions(kafka, tickets) {
  const changed = [...new Set(kafka.candidates.flatMap((c) => [...c.gained, ...c.lost]))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const ids = kafka.candidates.map((c) => esc(c.id));
  const comp = (name) => `<span class="comp">${esc(name)}</span>`;
  const state = (c, key) => (c.lost.includes(key) ? ' <strong class="lost">Regressed</strong>' : c.gained.includes(key) ? ' <span class="gained">Fixed</span>' : '');
  const rows = changed.map((key) => {
    const t = ticket(tickets, key);
    return `<tr data-ticket="${esc(key)}">
<th scope="row"><code>${esc(key)}</code> <span class="title">“${esc(t.title)}”</span></th>
${cell('Jira decision', comp(t.jira))}
${cell('Version A', comp(t.answers.A))}
${kafka.candidates.map((c) => cell(`Version ${c.id}`, `${comp(t.answers[c.id])}${state(c, key)}`, c.lost.includes(key) ? 'broke' : '')).join('\n')}
</tr>`;
  });
  return `<section id="regressions" aria-labelledby="regressions-h">
<h2 id="regressions-h">The ${changed.length} decisions ${and(ids)} change</h2>
<p>The score nets fixes against regressions, so a higher score can still break a decision A got right. Each row is a ticket where ${ids.join(' or ')} answers differently from A; the reference is the component people chose in Jira.</p>
${table(`Tickets where ${ids.join(' or ')} answers differently from A`, ['Ticket', 'Jira decision', 'Version A', ...ids.map((id) => `Version ${id}`)], rows)}
</section>`;
}

function missed(kafka, tickets, protect) {
  const test = keys(protect.tests);
  // Regressions the test does not run on: everything the version lost outside the protected tickets.
  const versions = kafka.candidates.map((c) => ({ id: c.id, missed: c.lost.filter((k) => !protect.tests.includes(k)) }));
  return versions.filter((r) => r.missed.length).map((r) => {
    const counts = protect.results.find((x) => x.id === r.id);
    const items = r.missed.map((key) => {
      const t = ticket(tickets, key);
      return `<li><code>${esc(key)}</code> “${esc(t.title)}”: people chose ${esc(t.jira)}, A routed it to ${esc(t.answers.A)}, ${esc(r.id)} routes it to ${esc(t.answers[r.id])}.</li>`;
    });
    const n = r.missed.length;
    const after = counts.blocked
      ? `The test on ${test} blocks ${esc(r.id)}. The replay reveals ${n} more ${plural(n, 'regression', 'regressions')} outside that test.`
      : `${esc(r.id)} passes the test on ${test}. Approval still requires a written reason.`;
    return `<div class="missed" data-missed="${esc(r.id)}">
<p>In version ${esc(r.id)}, the test on ${test} catches <span class="num">${of(counts.caughtByTests, counts.regressions)}</span> ${plural(counts.regressions, 'regression', 'regressions')}. ${after}</p>
<details><summary>The ${plural(n, 'regression', `${n} regressions`)} it does not run on</summary>
<ul class="facts">${items.join('\n')}</ul>
</details>
</div>`;
  }).join('\n');
}

function verdict(kafka, tickets) {
  const [protect, onTarget] = kafka.protection;
  const incidentB = onTarget.results.find((r) => r.id === 'B');
  const verb = (p, id) => (p.results.find((r) => r.id === id).blocked ? 'refuses' : 'allows');
  const blocked = protect.results.filter((r) => r.blocked).map((r) => r.id);
  const allowed = protect.results.filter((r) => !r.blocked).map((r) => r.id);
  const outcome = [blocked.length && `blocks ${and(blocked)}`, allowed.length && `allows ${and(allowed)}`].filter(Boolean).join(' and ');
  const rows = kafka.protection.flatMap((p) => p.results.map((r) => `<tr data-test="${esc(p.tests[0])}" data-version="${esc(r.id)}">
<th scope="row">${keys(p.tests)}</th>
${cell('Version', `Version ${esc(r.id)}`)}
${cell('Regressions caught by the test', `<span class="num">${of(r.caughtByTests, r.regressions)}</span>`)}
${cell('Approval', r.blocked ? '<strong class="mark">Blocked</strong>' : 'Allowed with a reason')}
</tr>`));
  return `<section id="verdict" aria-labelledby="verdict-h">
<h2 id="verdict-h">A shared test on <span class="key">${esc(protect.tests[0])}</span> ${esc(outcome)}</h2>
<p>A shared test confirms one Jira decision. The server refuses a version that routes a protected ticket differently, even with a written reason; other regressions can be approved with one.</p>
${missed(kafka, tickets, protect)}
<details><summary>Approval under each shared test</summary>
<p>Once the team confirms ${keys(protect.tests)}, the server ${verb(protect, 'B')} B. A test on the original incident ${keys(onTarget.tests)} catches ${of(incidentB.caughtByTests, incidentB.regressions)} ${incidentB.regressions === 1 ? 'regression' : 'regressions'} in B. With that test alone, the server ${verb(onTarget, 'B')} B.</p>
${table('Approval of B and C under each shared test', ['Shared test on', 'Version', 'Regressions caught by the test', 'Approval'], rows)}
</details>
</section>`;
}

function heldOut(kafka) {
  const rows = kafka.candidates.map(({ id, heldOut: h }) => `<tr>
<th scope="row">Version ${esc(id)}</th>
${cell('Score without the incident', `<span class="num">${h.before} → ${of(h.after, h.total)}</span>`)}
${cell('Change', `<span class="num">${signed(h.after - h.before)}</span>`)}
${cell('Fixed', keys(h.gained))}
${cell('Broke', keys(h.lost), 'broke')}
</tr>`);
  const scores = kafka.candidates.map(({ id, heldOut: h }) => `${esc(id)} <span class="num">${h.before} → ${of(h.after, h.total)}</span> (${signed(h.after - h.before)})`);
  return `<section id="held-out" aria-labelledby="held-out-h">
<h3 id="held-out-h">Without ${esc(kafka.target)}, the incident</h3>
<p>Each prompt line was written after reading ${keys([kafka.target])}, so scoring it there flatters the change. Without it: ${scores.join(', ')}.</p>
<details><summary>Tickets fixed and broken without the incident</summary>
${table(`Scores without ${kafka.target}`, ['Version', 'Score without the incident', 'Change', 'Fixed', 'Broke'], rows)}
</details>
</section>`;
}

// ---- protection exercise: every selection precomputed from the measure, swapped in by a few lines of script ----

const verdictOf = (r) => (r.blocked ? '<strong class="mark">Blocked</strong>' : r.caught.length + r.missed.length ? 'Allowed with a reason' : 'Allowed');

function outcome(kafka, keysOn) {
  const { results } = protectionOutcome(kafka, keysOn);
  const incident = keysOn.includes(kafka.target);
  return results.map((r) => {
    const total = r.caught.length + r.missed.length;
    const matches = !r.conflicts.includes(kafka.target);
    return `<div class="version" data-version="${esc(r.id)}"><h3>Version ${esc(r.id)}</h3>
<p class="state">${verdictOf(r)}${r.blocked ? ` by ${keys(r.conflicts)}` : ''}</p>
<p>Detected <span class="num">${of(r.caught.length, total)}</span> ${plural(total, 'regression', 'regressions')}: ${keys(r.caught)}</p>
<p>Missed: ${keys(r.missed)}</p>${incident ? `
<p class="note">The test on the incident ${keys([kafka.target])} ${matches ? `passes: ${esc(r.id)} routes it like Jira` : `fails: ${esc(r.id)} routes it differently from Jira`}.</p>` : ''}
</div>`;
  }).join('\n');
}

function exercise(kafka) {
  const choices = protectionChoices(kafka);
  const ids = kafka.candidates.map((c) => c.id);
  const why = (c) => (c.incident
    ? `<span class="why" data-incident>Incident the ${and(ids)} instructions were written from: ${ids.map((id) => `${esc(id)} ${c.matchesJira[id] ? 'routes it like Jira' : 'routes it differently from Jira'}`).join(', ')}</span>`
    : `<span class="why">Regressed in ${and(c.regressedIn)}</span>`);
  const boxes = choices.map((c) => `<label class="choice"><input type="checkbox" name="protect" value="${esc(c.key)}"><span><code>${esc(c.key)}</code> ${why(c)}</span></label>`);
  const subsets = selections(choices.map((c) => c.key));
  const outcomes = Object.fromEntries(subsets.map(sel => [sel.join(' '), outcome(kafka, sel)]));
  const rows = choices.map((c) => {
    const { results } = protectionOutcome(kafka, [c.key]);
    return `<tr>
<th scope="row"><code>${esc(c.key)}</code></th>
${cell('Role', c.incident ? 'Incident' : `Regressed in ${and(c.regressedIn)}`)}
${results.map((r) => cell(`Version ${r.id}`, `${verdictOf(r)}, detects <span class="num">${of(r.caught.length, r.caught.length + r.missed.length)}</span>`)).join('\n')}
</tr>`;
  });
  return `<section id="exercise" aria-labelledby="exercise-h">
<h2 id="exercise-h">Choose the tickets to protect</h2>
<p>Tick a ticket to make it a shared test. Each outcome comes from the recorded replay; no model runs.</p>
<form class="exercise" data-exercise hidden>
<fieldset><legend>Tickets to protect</legend>
${boxes.join('\n')}
</fieldset>
<div class="outcome" data-outcome aria-live="polite">${outcome(kafka, [])}</div>
</form>
<div data-exercise-static>
<p>Each ticket protected on its own:</p>
${table('Approval of B and C when one ticket is protected', ['Protected ticket', 'Role', ...kafka.candidates.map((c) => `Version ${c.id}`)], rows)}
</div>
<script type="application/json" id="exercise-data">${JSON.stringify(outcomes).replace(/</g, '\\u003c')}</script>
</section>`;
}

function leaks(kafka) {
  const l = kafka.leakage;
  return `<section id="leaks" aria-labelledby="leaks-h">
<h3 id="leaks-h">What the model could see</h3>
<ul class="facts">
<li>Only ${keys(l.inputFields)}, as of 1 ms before each decision: ${of(l.inputAtCutoff, kafka.total)} tickets.</li>
<li>The reference is the component chosen at the decision. Since then ${l.referenceChangedSince.length} ${plural(l.referenceChangedSince.length, 'ticket', 'tickets')} changed component (${keys(l.referenceChangedSince)}) and ${l.titleEditedSince.length} ${plural(l.titleEditedSince.length, 'title was', 'titles were')} edited.</li>
<li>Scored on today’s components, A would get ${of(l.activeIfScoredOnToday.matches, kafka.total)}, credited for ${keys(l.activeIfScoredOnToday.credited)} it got wrong at the time.</li>
</ul>
</section>`;
}

function projects(list) {
  const rows = list.map((p) => `<tr>
<th scope="row">${esc(p.project)}</th>
${cell('Score', `<span class="num">${p.before} → ${of(p.after, p.total)}</span>`)}
${cell('Fixed', `<span class="num">${p.gained.length}</span>`)}
${cell('Broke', `<span class="num">${p.lost.length}</span>`, 'broke')}
${cell('Without the incident', `<span class="num">${p.heldOut.before} → ${of(p.heldOut.after, p.heldOut.total)}</span>, ${p.heldOut.lost.length} broken`)}
${cell('Incident', keys([p.incident]))}
</tr>`);
  const names = and(list.map((p) => p.project));
  return `<section id="projects" aria-labelledby="projects-h">
<h3 id="projects-h">The same measure on ${esc(names)}</h3>
<p>Compare the overall score with the number of tickets that regressed in each public Jira project.</p>
${table(names, ['Project', 'Score', 'Fixed', 'Broke', 'Without the incident', 'Incident'], rows)}
</section>`;
}

function shopflow(shop) {
  const rows = shop.six.map((r) => `<tr>
<th scope="row">“${esc(r.term)}” to Payments</th>
${cell('Fixed', `<span class="num">${r.counts.fixes}</span> (${keys(r.inSample)}, its own sources)`)}
${cell('Fixed elsewhere', `<span class="num">${r.heldOut.fixes}</span>`)}
${cell('Against a shared test', `<span class="num">${r.counts['breaks-test']}</span>`, 'broke')}
${cell('Server', r.approved ? 'Approved' : `<strong class="mark">Refused</strong>: ${esc(r.error)}`)}
</tr>`);
  const x = shop.counterExample;
  const refused = shop.six.filter((r) => !r.approved).length;
  return `<section id="shopflow" aria-labelledby="shopflow-h">
<h3 id="shopflow-h">ShopFlow, six fictional tickets</h3>
<p>The project resolver checks the sample rules against three shared tests: ${shop.six.length - refused} approved, ${refused} refused.</p>
<details><summary>Each ShopFlow rule and a counter-example</summary>
<p>“Fixed elsewhere” excludes the tickets used to suggest each rule.</p>
${table('ShopFlow rules', ['Rule', 'Fixed', 'Fixed elsewhere', 'Against a shared test', 'Server'], rows)}
<p class="note">Synthetic counter-example ${keys([x.key])}, “${esc(x.title)}” (${esc(x.team)}): “transaction” breaks ${x.unprotected.counts.breaks}. Without a reason the server answers “${esc(x.unprotected.withoutReason)}” With a reason, the server ${x.unprotected.withReason ? 'approves it' : 'still refuses it'}. Once ${esc(x.key)} is a shared test: “${esc(x.protected.error)}”</p>
</details>
</section>`;
}

function limits(impact) {
  const text = formatImpact(impact).split('\n\n').at(-1).replace(/^Limits: /, '').replace(/\s+/g, ' ');
  return `<section id="limits" aria-labelledby="limits-h">
<h2 id="limits-h">Limits</h2>
<p>${esc(text)}</p>
<p>Reproduce from the repository, offline: <code>node scripts/measure-impact.mjs</code></p>
</section>`;
}

const css = `/* Hallmark · locked system: static/app/DESIGN.md shared frame (cream, ink, one yellow accent, Gochi Hand titles) · page: impact results · signature: the blocked verdict */
/* critique: a results page; tables stack into labelled rows on phones so no figure needs sideways scroll */
/* waive 58: a jury results page must carry every measured figure and limit; F6: .num already sets tabular-nums */
@font-face{font-family:"Gochi Hand";src:url("type/gochi-hand.woff2") format("woff2");font-display:block}
@font-face{font-family:"DM Mono";src:url("type/dm-mono.woff2") format("woff2");font-display:swap}
@font-face{font-family:"Geist";src:url("type/geist-latin.woff2") format("woff2");font-weight:100 900;font-display:swap}
:root{
 --ground:#f4eedf;--cotton:#fffaf0;--ink:#222222;--ink-soft:#55503f;--line:#d8cfbb;--rule:#aba28d;--accent:#ffe14d;--link:#164f42;--focus:#164f42;
 --hand:"Gochi Hand",cursive;--mono:"DM Mono",ui-monospace,monospace;--body:"Geist",ui-sans-serif,system-ui,sans-serif;
 --pad:clamp(16px,4vw,64px);--measure:68ch;--container:1200px;
}
*,*::before,*::after{box-sizing:border-box}
html,body{overflow-x:clip;background:var(--ground)}
body{margin:0;color:var(--ink);font:17px/1.55 var(--body);-webkit-font-smoothing:antialiased}
a{color:var(--link);text-underline-offset:4px}
a:hover{text-decoration-thickness:2px}
a:active{color:var(--ink)}
:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
h1,h2{margin:0;font-family:var(--hand);font-weight:400;overflow-wrap:break-word;min-width:0;text-wrap:balance}
p{margin:0;text-wrap:pretty}
.key{white-space:nowrap}
code{font-family:var(--mono);font-size:.88em;white-space:nowrap}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
[hidden]{display:none!important}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:var(--pad);top:-100px;background:var(--cotton);padding:8px 12px;border:1px solid var(--ink);border-radius:8px}
.skip:focus{top:8px}
.bar{background:var(--cotton);border-bottom:1px solid var(--rule)}
.bar-row,.wrap{max-width:var(--container);margin-inline:auto;padding-inline:var(--pad)}
.bar-row{display:flex;align-items:center;gap:16px;min-height:64px}
.brand{font:30px/1 var(--hand)}
.context{font:14px/1.3 var(--mono);color:var(--ink-soft);padding-left:16px;border-left:1px solid var(--rule)}
.back{margin-left:auto;display:inline-flex;align-items:center;min-height:44px;font:14px/1.3 var(--mono);white-space:nowrap}
main{padding-block:clamp(32px,6vw,72px) 32px}
section{padding-block:clamp(28px,4vw,48px);border-top:1px solid var(--line)}
section.hero{border-top:0;padding-top:0}
h1{font-size:clamp(40px,6vw,64px);line-height:1.05;max-width:18ch}
h2{font-size:clamp(28px,3.4vw,36px);line-height:1.15;margin-bottom:12px}
.lead{font-size:clamp(18px,1.6vw,20px);max-width:var(--measure);margin-top:16px}
section > p{max-width:var(--measure)}
.figures{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:28px 0 16px;border-block:2px solid var(--ink)}
.figure{padding:16px 16px 16px 0}
.figure + .figure{padding-left:16px;border-left:1px solid var(--line)}
.figure dt{font-size:15px;color:var(--ink-soft)}
.figure dd{margin:4px 0 0;font-size:15px;color:var(--ink-soft)}
.figure .num{display:block;font-size:clamp(26px,3.4vw,38px);line-height:1.1;color:var(--ink)}
.figure:nth-child(2) .num{background:var(--accent);justify-self:start;width:max-content;padding:0 4px;margin-left:-4px}
.source,.note{font-size:15px;color:var(--ink-soft)}
.note{margin-top:16px}
.table{margin-top:16px}
table{width:100%;border-collapse:collapse;background:var(--cotton);border:1px solid var(--rule);border-radius:10px;overflow:hidden}
th,td{text-align:left;vertical-align:top;padding:12px 16px;border-bottom:1px solid var(--line)}
thead th{font-weight:500;font-size:15px;color:var(--ink-soft);background:var(--ground)}
tbody th{font-weight:600}
tr:last-child > *{border-bottom:0}
.mark{background:var(--accent);padding:0 4px;border-radius:4px;font-weight:600}
.facts{margin:16px 0 0;padding:0;list-style:none;display:grid;gap:12px;max-width:var(--measure)}
.title{display:block;font-weight:400;color:var(--ink-soft);font-size:15px;max-width:40ch;overflow-wrap:anywhere}
.lost{font-weight:600;text-decoration:underline 2px;text-underline-offset:4px}
.gained{color:var(--ink-soft)}
.comp{white-space:nowrap}
.missed{margin-top:24px;max-width:var(--measure)}
.missed .facts{margin-block:0}
.facts li{padding-left:16px;border-left:2px solid var(--line)}
.exercise{display:grid;grid-template-columns:minmax(0,22rem) minmax(0,1fr);gap:24px;margin-top:20px;align-items:start}
fieldset{margin:0;padding:8px 16px 12px;border:1px solid var(--rule);border-radius:10px;background:var(--cotton);min-width:0}
legend{padding:0 6px;font-weight:600}
.choice{display:flex;gap:12px;align-items:flex-start;min-height:44px;padding:10px 0;cursor:pointer}
.choice + .choice{border-top:1px solid var(--line)}
.choice input{flex:none;width:20px;height:20px;margin:2px 0 0;accent-color:var(--ink)}
.choice input:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.why{display:block;font-size:15px;color:var(--ink-soft)}
.outcome{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:16px}
.version{display:grid;gap:6px;align-content:start;padding:16px;background:var(--cotton);border:1px solid var(--rule);border-radius:10px}
.version h3{margin:0;font-size:17px}
.version .state{font-size:19px}
.version .note{margin-top:4px}
.contents{margin-top:24px}
.contents ol{display:flex;flex-wrap:wrap;gap:4px 8px;margin:0;padding:0;list-style:none;counter-reset:part}
.contents li{counter-increment:part}
.contents a{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 12px;border:1px solid var(--rule);border-radius:999px;background:var(--cotton);color:var(--ink);text-decoration:none;font-size:15px}
.contents a::before{content:counter(part);font:13px/1 var(--mono);color:var(--ink-soft)}
.contents a:hover{border-color:var(--ink)}
section[id]{scroll-margin-top:16px}
.part{padding-block:clamp(36px,5vw,64px) 0;border-top:2px solid var(--ink)}
.part p{margin-top:8px;max-width:var(--measure);color:var(--ink-soft)}
.part + section{border-top:0}
section > h3{margin:0 0 8px;font:400 clamp(24px,2.6vw,28px)/1.2 var(--hand)}
details{margin-top:16px;max-width:100%}
summary{display:flex;align-items:center;gap:8px;min-height:44px;width:max-content;max-width:100%;cursor:pointer;color:var(--link);text-decoration:underline;text-underline-offset:4px;list-style:none}
summary::-webkit-details-marker{display:none}
summary::before{content:"+";display:inline-grid;place-items:center;flex:none;width:22px;height:22px;border:1px solid currentColor;border-radius:6px;font:15px/1 var(--mono);text-decoration:none}
details[open] > summary::before{content:"−"}
summary:hover{text-decoration-thickness:2px}
details > :not(summary){margin-top:12px}
details > p{max-width:var(--measure)}
.missed > p{max-width:var(--measure)}
footer{border-top:1px solid var(--rule);background:var(--cotton)}
footer .wrap{display:flex;flex-wrap:wrap;gap:8px 24px;align-items:center;justify-content:space-between;min-height:72px;font-size:15px;color:var(--ink-soft)}
footer .back{margin-left:0}
@media (max-width:640px){
 body{font-size:16px}
 .context{display:none}
 .figures{grid-template-columns:minmax(0,1fr)}
 .figure,.figure + .figure{padding:12px 0;border-left:0}
 .figure + .figure{border-top:1px solid var(--line)}
 .contents ol{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 .contents li:last-child:nth-child(odd){grid-column:1/-1}
 .contents a{width:100%;min-width:0;min-height:48px;padding:8px 12px;border-radius:12px;font-size:16px;line-height:1.25}
 thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
 table,tbody,tr,th,td{display:block;width:100%}
 tbody tr{border-bottom:1px solid var(--rule)}
 tbody th{background:var(--ground);border-bottom:1px solid var(--line)}
 td{display:grid;grid-template-columns:minmax(0,9.5em) minmax(0,1fr);gap:12px;border-bottom:0;padding-block:8px}
 td::before{content:attr(data-label);color:var(--ink-soft);font-size:14px}
 .exercise{grid-template-columns:minmax(0,1fr)}
}`;

// The exercise form shows once script runs (its static table stays for visitors without it), with the outcome of the
// boxes the browser restored. Back to the demo with history when the visitor came from it, so the in-memory ShopFlow tab state can come back from
// the browser's back-forward cache; a direct visit falls back to the plain link.
const back = `const form = document.querySelector('[data-exercise]');
if (form) {
  const outcomes = JSON.parse(document.getElementById('exercise-data').textContent);
  const out = form.querySelector('[data-outcome]');
  const show = () => { out.innerHTML = outcomes[[...form.querySelectorAll('input[name="protect"]:checked')].map((i) => i.value).join(' ')]; };
  form.addEventListener('change', show);
  show();
  form.hidden = false;
  document.querySelector('[data-exercise-static]').hidden = true;
}
document.querySelectorAll('[data-back]').forEach((a) => a.addEventListener('click', (e) => {
  try { if (history.length > 1 && new URL(document.referrer).origin === location.origin) { e.preventDefault(); history.back(); } } catch {}
}));`;

/** The whole page as one HTML string, every figure read from `impact` (the output of measureImpact()) and each ticket from `tickets`. */
export function renderImpactPage(impact, tickets = recordedTickets()) {
  const { kafka } = impact;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(question)} · Takeover</title>
<meta name="description" content="Recorded, offline replay of versions A, B and C on ${kafka.total} Kafka routing decisions: every regression, then which ones shared tests block, and the limits.">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<style>${css}</style>
</head>
<body>
<a class="skip" href="#main">Skip to results</a>
<header class="bar"><div class="bar-row"><span class="brand">Takeover</span><span class="context">Impact measure</span><a class="back" href="./" data-back>Back to the demo</a></div></header>
<main id="main"><div class="wrap">
${hero(kafka)}
${regressions(kafka, tickets)}
${verdict(kafka, tickets)}
${exercise(kafka)}
<div class="part" id="method"><h2>How far the measure holds</h2><p>Checks on the figures above: the incident left out, what the model could see, the same measure on ${esc(and(impact.projects.map((p) => p.project)))}, and the ShopFlow sample.</p></div>
${heldOut(kafka)}
${leaks(kafka)}
${projects(impact.projects)}
${shopflow(impact.shop)}
${limits(impact)}
</div></main>
<footer><div class="wrap"><p>Generated at build time from <code>scripts/measure-impact.mjs</code>.</p><a class="back" href="./" data-back>Back to the demo</a></div></footer>
<script>${back}</script>
</body>
</html>
`;
}

const font = fileURLToPath(new URL('../static/app/src/workspace/fonts/geist-latin.woff2', import.meta.url));

/** Writes impact.html and the body font into `outDir` (Gochi Hand and DM Mono already come from static/app/public). */
export async function writeImpactPage(outDir) {
  await mkdir(join(outDir, 'type'), { recursive: true });
  await copyFile(font, join(outDir, 'type/geist-latin.woff2'));
  await writeFile(join(outDir, 'impact.html'), renderImpactPage(await measureImpact()));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2];
  if (!out) throw new Error('Usage: node scripts/impact-page.mjs <outDir>');
  await writeImpactPage(resolve(out));
  console.log(`Wrote ${join(out, 'impact.html')}`);
}
