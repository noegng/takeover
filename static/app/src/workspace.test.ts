import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correct, evaluate, initialState, recordedVersion } from './decision.ts';
import { barContext, kafkaNav, projectNav, switchLink, returnRow, ticketOrigin, nextInQueue, agentProgress, agreement, behaviourCells, decisionGate, guide, movedRows, provenance, versionName } from './workspace.ts';
import type { AgentState, Version, ViewModel } from './takeover-types.ts';

const protect = { issueKey: 'KAFKA-21244', team: 'group-coordinator', reason: 'Broker-side configuration' };

function vm(state: AgentState, candidate: Version | null, extra: Partial<ViewModel> = {}): ViewModel {
  return {
    state, candidate, report: candidate ? evaluate(state, candidate) : null,
    draft: candidate?.skill ?? state.active.skill, localAvailable: false, busy: null, progress: 0, error: '', notice: '', ...extra,
  };
}

const B = recordedVersion('B');
const first = () => vm(initialState(), B);

test('first visit asks whether B replaces A and counts what moves', () => {
  const g = guide(first(), B.skill);
  assert.equal(g.title, 'Should Version B replace Version A?');
  assert.equal(g.next, 'It moves 4 of 49 past decisions: 3 fixes, 1 ticket broken.');
  assert.equal(g.step, 'decide');
});

test('an edited text blocks approval and rejection of the old report until replay or discard', () => {
  const view = first();
  const edited = decisionGate(view, `${B.skill} Prefer clients.`, 'Reviewed');
  assert.match(edited.approve, /not been replayed/);
  assert.equal(edited.reject, edited.approve);
  assert.equal(guide(view, `${B.skill} Prefer clients.`).title, 'Replay your instructions');
  const discarded = decisionGate(view, B.skill, 'Reviewed');
  assert.deepEqual([discarded.approve, discarded.reject], ['', '']);
});

test('a generated draft with no replay cannot be decided', () => {
  const state = initialState();
  const gate = decisionGate(vm(state, null, { draft: `${state.active.skill} New line.` }), `${state.active.skill} New line.`, 'x');
  assert.match(gate.approve, /not been replayed/);
  assert.match(gate.reject, /not been replayed/);
});

test('a regression needs a reason; the missing reason is reported apart from hard blocks', () => {
  const none = decisionGate(first(), B.skill, '  ');
  assert.equal(none.needsReason, true);
  assert.equal(none.reasonMissing, true);
  assert.ok(none.approve);
  assert.equal(none.reject, '');
  assert.equal(decisionGate(first(), B.skill, 'Accept KAFKA-21244').approve, '');
});

test('a conflict with a protected test blocks activation but not rejection', () => {
  const state = correct(initialState(), protect);
  const gate = decisionGate(vm(state, B), B.skill, 'Accept the risk');
  assert.match(gate.approve, /KAFKA-21244/);
  assert.equal(gate.needsReason, false);
  assert.equal(gate.reasonMissing, false);
  assert.equal(gate.reject, '');
  assert.equal(guide(vm(state, B), B.skill).title, 'Version B fails your saved test');
});

test('the active version cannot be activated again', () => {
  const A = recordedVersion('A');
  assert.match(decisionGate(vm(initialState(), A), A.skill, 'x').approve, /already the active/);
});

test('a running job blocks both decisions', () => {
  const gate = decisionGate(vm(initialState(), null, { busy: 'replay' }), B.skill, 'x');
  assert.match(gate.approve, /replay is running/);
  assert.equal(gate.reject, gate.approve);
});

test('moved rows list conflicts, then breaks, then fixes, with the reference used', () => {
  const state = correct(initialState(), protect);
  const rows = movedRows(state, B, evaluate(state, B));
  assert.deepEqual(rows.map((r) => [r.issueKey, r.outcome]), [
    ['KAFKA-21244', 'conflict'], ['KAFKA-21298', 'fixed'], ['KAFKA-21297', 'fixed'], ['KAFKA-21140', 'fixed'],
  ]);
  assert.deepEqual([rows[0]!.before, rows[0]!.after, rows[0]!.reference, rows[0]!.yours], ['group-coordinator', 'clients', 'group-coordinator', true]);
});

test('behaviour cells cover the 49 tickets and agree with the report', () => {
  const view = first();
  const cells = behaviourCells(view.state, B, view.report);
  assert.equal(cells.length, 49);
  assert.equal(cells.filter((c) => c.before).length, 37);
  assert.equal(cells.filter((c) => c.after).length, 39);
  assert.deepEqual(cells.filter((c) => c.outcome === 'broken').map((c) => c.issueKey), ['KAFKA-21244']);
  assert.ok(behaviourCells(view.state, null, null).every((c) => c.after === null && c.outcome === null));
});

test('agreement follows corrections before Jira', () => {
  const A = recordedVersion('A');
  assert.equal(agreement(initialState(), A), 37);
  // KAFKA-21738: A agrees with Jira (clients); a correction to streams makes A wrong there.
  assert.equal(agreement(correct(initialState(), { issueKey: 'KAFKA-21738', team: 'streams', reason: 'Owned by Streams' }), A), 36);
});

test('names and provenance never pass a local run off as recorded', () => {
  assert.equal(versionName(B), 'Version B');
  assert.match(provenance(B), /^Recorded on 9 Dec 2026 with Qwen2\.5-7B-Instruct, not re-run here\.$/);
  assert.doesNotMatch(provenance(recordedVersion('C')), /9 Dec/);
  const local: Version = { ...B, id: 'local-2026-12-11T10:00:00.000Z', source: 'local' };
  assert.match(versionName(local), /^Version \d\d:\d\d$/);
  assert.match(provenance(local), /^Replayed in this browser at \d\d:\d\d with the local model, free, on all 49 tickets\.$/);
});

test('saving an example does not inflate measured Jira agreement', () => {
  const state = correct(initialState(), { ...protect, team: 'clients' });
  assert.deepEqual(agentProgress(state), { baseline: 37, active: 37, held: 0 });
  assert.deepEqual(agentProgress({ ...state, active: recordedVersion('B') }), { baseline: 37, active: 39, held: 1 });
});

test('ticket navigation keeps the source view and the filtered queue', () => {
  assert.equal(ticketOrigin('#agent', 'cards'), 'agent');
  assert.equal(ticketOrigin('#history', 'inbox'), 'history');
  assert.equal(ticketOrigin('#KAFKA-21298', 'review'), 'review');
  assert.equal(ticketOrigin('#cards', 'inbox'), 'cards');
  assert.equal(ticketOrigin('#review', 'cards'), 'review');
  assert.equal(ticketOrigin('#review-cards', 'inbox'), 'cards');
  assert.equal(ticketOrigin('#proposal', 'cards'), 'review');
  assert.equal(ticketOrigin('#tickets', 'cards'), 'inbox');
  const state = initialState();
  assert.equal(nextInQueue(state, 'KAFKA-21298', 'KAFKA-21298', 'all'), undefined);
  assert.equal(nextInQueue(state, 'KAFKA-21298', 'KAFKA-21591', 'pending'), 'KAFKA-21591');
});

test('saving in the middle keeps the following pending ticket', () => {
  const state = correct(initialState(), {issueKey:'KAFKA-21302',team:'streams',reason:'Stream task'});
  assert.equal(nextInQueue(state,'KAFKA-21302','','pending'),'KAFKA-21297');
});

test('return from a removed row keeps the nearest surviving spot', () => {
  const keys = ['a','b','c','d'];
  assert.equal(returnRow(keys, 'b', ['a','b','c']), 'b');
  assert.equal(returnRow(keys, 'b', ['a','c','d']), 'c');
  assert.equal(returnRow(keys, 'd', ['a','c']), 'c');
  assert.equal(returnRow(keys, 'c', []), undefined);
});

test('ticket impact opens with risks and keeps unchanged saved tests accessible', async () => {
  const { impactView } = await import('./workspace.ts');
  const state = correct(initialState(), { ...protect, issueKey: 'KAFKA-21298', team: 'streams' });
  const model = vm(state, recordedVersion('B'));
  const html = impactView(model, 'changed');
  assert.doesNotMatch(html, /<summary|<details/);
  assert.match(html, /data-filter="changed" aria-pressed="true"/);
  assert.match(html, /move-KAFKA-21244/);
  const saved = impactView(model, 'saved');
  assert.match(saved, /move-KAFKA-21298/);
  assert.doesNotMatch(saved, /move-KAFKA-21244/);
  assert.equal((impactView(model, 'all').match(/data-key="move-/g) ?? []).length, 49);
});

test('the bar names where the page sits and links both ways between the project and the Kafka demo', () => {
  assert.equal(barContext(true, 'SHOP', true), '<span class="bar-context">Sample project <strong>SHOP</strong> · Jira Cloud app, built on Forge</span>');
  assert.match(barContext(true, 'OPS', false), /Jira project <strong>OPS<\/strong>/);
  assert.equal(barContext(true, '', false), '');
  assert.match(switchLink(true, 'SHOP', true), /class="project-switch" href="#home">Kafka demo/);
  assert.match(barContext(true, 'SHOP', true), /built on Forge/);
  assert.doesNotMatch(barContext(true, 'OPS', false), /Forge/);
  const kafka = barContext(false, 'SHOP', true);
  assert.match(kafka, /Recorded demo <strong>Kafka<\/strong>/);
  assert.match(kafka, /class="project-switch" href="#project"><span aria-hidden="true">←<\/span>&nbsp;ShopFlow demo/);
  assert.match(barContext(false, 'OPS', false), /Jira project OPS<\/a>/);
  assert.match(barContext(false, '', false), /About Jira integration/);
  assert.doesNotMatch(barContext(false, '<b>', false), /<b>/);
});

test('the public demo bar holds one nav: Kafka demo, then the two proofs in new isolated tabs, said in words', () => {
  const nav = projectNav('SHOP', true);
  assert.match(nav, /^<nav class="project-nav" aria-label="Demo">/);
  const links = [...nav.matchAll(/<a ([^>]*)>([^<]*)/g)].map(m => ({ attrs: m[1] ?? '', label: (m[2] ?? '').replace(/&nbsp;/g, ' ').trim() }));
  assert.deepEqual(links.map(l => l.label), ['Kafka demo', 'See it in Jira', 'See replay results']);
  assert.deepEqual(links.map(l => /href="([^"]*)"/.exec(l.attrs)?.[1]), ['#home', './jira.html', './impact.html']);
  for (const l of links.slice(1)) {
    assert.match(l.attrs, /target="_blank"/);
    assert.match(l.attrs, /rel="noopener"/);
    assert.match(l.attrs, /aria-describedby="pj-proof-note"/);
    assert.match(l.attrs, /class="project-proof"/);
  }
  assert.match(nav, /<span class="visually-hidden" id="pj-proof-note">New tabs keep your decisions here\.<\/span>/);
});

test('outside the public demo the project bar keeps the single Kafka link and no proof links', () => {
  assert.equal(projectNav('OPS', false), switchLink(true, 'OPS', false));
  assert.doesNotMatch(projectNav('OPS', false), /jira\.html|impact\.html|pj-proof-note/);
});

test('the Kafka nav marks one current tab, Home on the home page, and never Agent there', () => {
  const current = (html: string) => [...html.matchAll(/<a href="#([\w-]+)" aria-current="page">([^<]+)</g)].map(m => m[2]);
  assert.deepEqual(current(kafkaNav('home', 'inbox')), ['Home']);
  assert.match(kafkaNav('home', 'agent'), /<a href="#agent">Agent<\/a>/);
  assert.deepEqual(current(kafkaNav('agent', 'inbox')), ['Agent']);
  assert.deepEqual(current(kafkaNav('cards', 'inbox')), ['Review']);
  assert.deepEqual(current(kafkaNav('ticket', 'review')), ['Proposal']);
  assert.match(kafkaNav('home', 'inbox'), /^<nav aria-label="Kafka demo"><a href="#home"/);
});

test('Kafka pages name recorded versions Version A, B or C in visible text, never Skill', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['workspace.ts', 'review-surface.ts', 'version-name.ts', 'verdict-view.ts', 'coach-view.ts', 'ticket-guide.ts']) {
    const code = (await readFile(new URL(file, import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /Skill [A-C$]/, file);
  }
});
