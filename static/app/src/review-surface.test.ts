import { reasonChips } from './coach-view.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, correct } from './decision.ts';
import { replayMap, evidence, marginNote, homePage } from './review-surface.ts';
import { recordedRouting } from './routing-data.ts';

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
  const fresh = homePage(12, false, false);
  assert.match(fresh,/href="#review-cards">Start reviewing/);
  assert.match(fresh,/KAFKA-21298/);
  assert.match(fresh,/recorded versions/);
  assert.match(fresh,/Jira stays unchanged/);
  assert.match(homePage(7,true,true), /Resume review/);
  assert.match(homePage(0,true,false), /href="#proposal">Compare versions/);
});

test('home shares the ShopFlow promise and states what is recorded, left and kept apart', () => {
  const fresh = homePage(12, false, false);
  assert.match(fresh, /Which decisions would <em>change/);
  assert.match(fresh, /Skill A matched Jira on KAFKA-21244\. Skill B disagrees\. A test can block a routing rule in ShopFlow or a recorded agent version here/);
  assert.ok(fresh.indexOf('KAFKA-21244') < fresh.indexOf('A test can block'));
  assert.match(fresh, /<strong>12 of 49<\/strong> past tickets/);
  assert.match(fresh, /12 of 49 tickets to review/);
  assert.match(fresh, /Skill A matched 37\/49 Jira decisions, Skill B 39\/49/);
  assert.match(fresh, /no AI runs on this page/);
  assert.match(fresh, /stay in this browser, apart from ShopFlow and from Jira/);
  assert.doesNotMatch(homePage(12, false, true), /no AI runs/);
});
