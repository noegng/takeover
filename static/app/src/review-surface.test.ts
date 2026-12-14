import { reasonChips } from './coach-view.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, correct, recordedVersion } from './decision.ts';
import { ticketsFor } from './inbox.ts';
import { replayMap, evidence, marginNote, homePage } from './review-surface.ts';
import { recordedRouting } from './routing-data.ts';

/** Version A active, with the first n disagreements saved as tests (Version A disagrees on 12 of 49). */
const reviewed = (n: number) => ticketsFor(initialState(), '', 'pending').slice(0, n)
  .reduce((s, c) => correct(s, { issueKey: c.issueKey, team: c.jira, reason: 'Checked' }), initialState());

test('map always counts each ticket once, even when a historical agreement is challenged', () => {
  const initial = initialState();
  const next = correct(initial, { issueKey:'KAFKA-21244', team:'clients', reason:'<script>' });
  const html = replayMap(next, 'KAFKA-21298');
  assert.equal((html.match(/data-cell=/g) ?? []).length, 49);
  assert.equal((html.match(/data-cell="pending"/g) ?? []).length, 12);
  assert.equal((html.match(/data-cell="saved"/g) ?? []).length, 1);
  assert.equal((html.match(/data-cell="match"/g) ?? []).length, 36);
  assert.doesNotMatch(html, /<script>/);
});

test('the quote preserves the masked title and hides later fields', () => {
  for (const ticket of recordedRouting.cases) {
    const html = evidence({...ticket, today:{...ticket.today, summary:'future-only'}}, 'instruction <script>');
    assert.doesNotMatch(html, /future-only|<script>/);
    assert.ok(html.includes('<mark>'));
    assert.ok(html.includes('instruction &lt;script&gt;'));
  }
});

test('session shows the current ticket and protected choices before the full map', () => {
  const state = correct(initialState(), {issueKey:'KAFKA-21298',team:'streams',reason:'Task'});
  const html = replayMap(state,'KAFKA-21591',['KAFKA-21298','KAFKA-21591']);
  const list = html.split('<dialog')[0]!;
  assert.match(list,/href="#KAFKA-21298".*Saved test/);
  assert.match(list,/href="#KAFKA-21591" aria-current="true"/);
  assert.match(html, /<dialog [^>]+>[\s\S]*class="matrix"/);
  assert.doesNotMatch(html, /<details|<summary/);
});

test('notebook margin only reports actual saved tests and links to the comparison', () => {
  const state = initialState();
  assert.match(marginNote(state), /first test/);
  const updated = correct(state, {issueKey:'KAFKA-21298',team:'streams',reason:'Task'});
  assert.match(marginNote(updated), /1 saved test\b/);
  assert.match(marginNote(updated), /href="#proposal"/);
});

test('the plain title stays visible while technical details start closed', () => {
  const ticket = recordedRouting.cases[0]!;
  const html = evidence(ticket, 'active instructions');
  const [visible, extra] = html.split('<dialog class="reading-sheet context"');
  assert.match(html, /aria-haspopup="dialog"/);
  assert.doesNotMatch(html, /<summary|<dialog[^>]* open/);
  assert.match(visible!, /<h1 /);
  assert.doesNotMatch(visible!, /Original Jira title|Worth checking/);
  assert.match(extra!, /Original Jira title/);
  assert.match(extra!, /Worth checking/);
  assert.match(extra!, /active instructions/);
});

test('quick reasons identify the save action and escape user-entered text', () => {
  const html = reasonChips(['Use <streams>'], '');
  assert.match(html, /Save and continue/);
  assert.doesNotMatch(html, /<streams>/);
});

test('home explains the human decision and adapts to progress and replay availability', () => {
  const fresh = homePage(initialState(), false, false);
  assert.match(fresh,/href="#review-cards">Start reviewing/);
  assert.match(fresh,/KAFKA-21298/);
  assert.match(fresh,/recorded versions/);
  assert.match(fresh,/Jira stays unchanged/);
  assert.match(homePage(reviewed(5),true,true), /Resume review/);
  assert.match(homePage(reviewed(12),true,false), /href="#proposal">Compare versions/);
});

test('home shares the ShopFlow promise and states what is recorded, left and kept apart', () => {
  const fresh = homePage(initialState(), false, false);
  assert.match(fresh, /Which decisions would <em>change/);
  assert.match(fresh, /<strong>12 of 49<\/strong> past tickets/);
  assert.match(fresh, /12 of 49 tickets to review/);
  assert.match(fresh, /Version A matched 37\/49 Jira decisions and Version B 39\/49/);
  assert.match(fresh, /no AI runs on this page/);
  assert.doesNotMatch(homePage(initialState(), false, true), /no AI runs/);
});

test('home names the three recorded versions, never skills', () => {
  for (const html of [homePage(initialState(), false, false), homePage(initialState(), false, true), homePage(reviewed(12), true, false, 'SHOP', true)]) {
    assert.doesNotMatch(html, /Skill/);
    assert.match(html, /Version A/);
  }
  assert.match(homePage(initialState(), false, false), /Versions A, B and C/);
  assert.match(homePage(initialState(), false, false), /AI, Version A/);
});

test('home tells the incident and the added line before naming the broken ticket', () => {
  const lead = homePage(initialState(), false, false).match(/<p class="lead">([\s\S]*?)<\/p>/)![1]!;
  assert.match(lead, /Version B adds one line to Version A to fix the incident KAFKA-21298/);
  assert.ok(lead.indexOf('KAFKA-21298') < lead.indexOf('KAFKA-21244'), 'incident before the broken ticket');
  assert.match(lead, /KAFKA-21244, a ticket Version A routed like the person who triaged it/);
});

test('home bridges to the ShopFlow demo, the Jira project, or the Jira integration', () => {
  const bridge = (html: string) => html.match(/<p class="welcome-bridge">([\s\S]*?)<\/p>/)![1]!;
  const demo = bridge(homePage(initialState(), false, false, 'SHOP', true));
  assert.match(demo, /In ShopFlow, a saved decision blocks a routing rule\. Here it blocks a new version of an AI router/);
  assert.match(demo, /<a class="paper-link" href="#project">Open the ShopFlow demo<\/a>/);
  assert.match(bridge(homePage(initialState(), false, false, 'OPS', false)), /href="#project">Open Jira project OPS<\/a>/);
  assert.match(bridge(homePage(initialState(), false, false)), /href="#project">About Jira integration<\/a>/);
  assert.doesNotMatch(homePage(initialState(), false, false, '<b>', false), /<b>/);
  const html = homePage(initialState(), false, false, 'SHOP', true);
  assert.doesNotMatch(html.match(/<div class="welcome-start">[\s\S]*?<\/div>/)![0], /#project/, 'the start link stays the first link of .welcome-start');
});

test('home separates recorded answers from tests saved here and tests stored by Forge', () => {
  const fact = (html: string, dt: string) => html.match(new RegExp(`<dt>${dt}</dt><dd>([\\s\\S]*?)</dd>`))![1]!;
  const forge = homePage(initialState(), false, false, 'OPS', false);
  assert.match(fact(forge, 'Recorded answers'), /not re-run/);
  assert.match(fact(forge, 'Your tests'), /Tests you save here stay in this browser/);
  assert.match(fact(forge, 'Your tests'), /Forge stores the tests of Jira project OPS for that project\. They are not used here/);
  assert.match(fact(homePage(initialState(), false, false, 'SHOP', true), 'Your tests'), /ShopFlow tests live in the memory of its tab/);
  assert.match(fact(homePage(initialState(), false, false), 'Your tests'), /In Jira, Forge stores each project’s tests/);
});

test('home keeps the 12 initial disagreements apart from what is left to review after saved tests (V8-5)', () => {
  const fact = (html: string) => html.match(/<dt>To review<\/dt><dd>([\s\S]*?)<\/dd>/)![1]!;
  const fresh = fact(homePage(initialState(), false, false));
  assert.match(fresh, /<strong>12 of 49<\/strong> past tickets: the AI \(Version A\) and the person who routed them disagree\./);
  assert.doesNotMatch(fresh, /left to review/);
  const two = homePage(reviewed(2), true, false);
  assert.match(fact(two), /<strong>12 of 49<\/strong> past tickets: the AI \(Version A\) and the person who routed them disagree\. 10 left to review after 2 saved tests\./);
  assert.doesNotMatch(fact(two), /10 of 49/);
  assert.match(fact(homePage(reviewed(1), true, false)), /11 left to review after 1 saved test\./);
  assert.match(fact(homePage(reviewed(12), true, false)), /<strong>12 of 49<\/strong>[\s\S]*None left to review after 12 saved tests\./);
});

test('home says what is left to review once another version is active (V8-5)', () => {
  const fact = (html: string) => html.match(/<dt>To review<\/dt><dd>([\s\S]*?)<\/dd>/)![1]!;
  const b = { ...initialState(), active: recordedVersion('B') };
  assert.match(fact(homePage(b, true, false)), /<strong>12 of 49<\/strong>[\s\S]*10 left to review with Version B active\./);
  const c = correct({ ...initialState(), active: recordedVersion('C') }, { issueKey: 'KAFKA-21298', team: 'streams', reason: 'Checked' });
  const left = ticketsFor(c, '', 'pending').length;
  assert.match(fact(homePage(c, true, false)), new RegExp(`${left} left to review after 1 saved test with Version C active\\.`));
});
