import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from './session.ts';
import { initialState, recordedVersion } from './decision.ts';
import type { ViewModel } from './takeover-types.ts';

function fixture() {
  let raw: string | null = null;
  let vm: ViewModel;
  const store = {
    read: () => raw,
    write: (value: string) => { raw = value; },
  };
  function open() {
    return createSession(store, (view) => { vm = view; }, null);
  }
  return { open, view: () => vm, store };
}

const protect = { type: 'correct', correction: {
  issueKey: 'KAFKA-21244', team: 'group-coordinator', reason: 'Broker-side configuration',
} } as const;

test('a later correction blocks approval from a stale tab', async () => {
  const { open, view } = fixture();
  const first = open();
  const second = open();
  await first(protect);
  await second({ type: 'approve', reason: 'Accept the risk' });
  assert.ok(view().error);
  open();
  assert.equal(view().state.active.id, 'A');
  assert.deepEqual(view().report?.conflicts, ['KAFKA-21244']);
});

test('the approved version becomes the next baseline, including after reload', async () => {
  const { open, view } = fixture();
  const act = open();
  await act({ type: 'approve', reason: 'Reviewed the moved ticket' });
  assert.equal(view().state.active.id, 'B');
  const next = open();
  await next({ type: 'load', id: 'C' });
  assert.equal(view().report?.before, 39);
  assert.equal(view().report?.after, 35);
  assert.equal(view().state.history.length, 1);
});

test('a failed save cannot activate a candidate', async () => {
  const { open, view, store } = fixture();
  const act = open();
  store.write = () => { throw new Error('Storage full'); };
  await act({ type: 'approve', reason: 'Reviewed' });
  assert.equal(view().state.active.id, 'A');
  assert.ok(view().error);
});

test('stopping a replay discards even a late successful answer', async () => {
  const { store, view, open } = fixture();
  open();
  const late = view().candidate!;
  let current = view();
  let resolve!: (value: typeof late) => void;
  const response = new Promise<typeof late>((done) => { resolve = done; });
  const act = createSession(store, (vm) => { current = vm; }, async () => ({
    suggest: async () => late.skill,
    replay: async () => response,
  }));
  const pending = act({ type: 'replay', skill: late.skill });
  await Promise.resolve();
  await act({ type: 'stop' });
  resolve(late);
  await pending;
  assert.equal(current.candidate, null);
  assert.equal(current.busy, null);
  assert.equal(current.state.history.length, 0);
});

test('generated text cannot be approved before replay', async () => {
  const { store } = fixture();
  let current!: ViewModel;
  const act = createSession(store, (vm) => { current = vm; }, async () => ({
    suggest: async () => 'Proposed routing instructions',
    replay: async () => { throw new Error('Unexpected replay'); },
  }));
  await act(protect);
  await act({ type: 'suggest' });
  assert.equal(current.draft, 'Proposed routing instructions');
  assert.equal(current.report, null);
  await act({ type: 'approve', reason: 'Too early' });
  assert.ok(current.error);
  assert.equal(current.state.active.id, 'A');
});

test('a protected decision follows the reviewer from B to C and survives reload', async () => {
  const { open, view } = fixture();
  const act = open();
  await act(protect);
  await act({ type: 'reject', reason: 'Protect the coordinator route' });
  const next = open();
  await next({ type: 'load', id: 'C' });
  assert.deepEqual(view().report?.conflicts, ['KAFKA-21244']);
  assert.equal(view().report?.after, 35);
  await next({ type: 'approve', reason: 'Accept the risk' });
  assert.ok(view().error);
  assert.equal(view().state.active.id, 'A');
  assert.equal(view().state.history.length, 1);
});

test('the replay separates the example supplied to the model from the other tickets', async () => {
  const { open, view, store } = fixture();
  open();
  const b = view().candidate!;
  let current!: ViewModel;
  const act = createSession(store, (vm) => { current = vm; }, async () => ({
    suggest: async () => b.skill,
    replay: async () => ({ ...b, id: 'local-test', source: 'local' }),
  }));
  await act({ type: 'correct', correction: {
    issueKey: 'KAFKA-21298', team: 'streams', reason: 'Streams runtime',
  } });
  await act({ type: 'suggest' });
  await act({ type: 'replay', skill: b.skill });
  assert.match(current.notice, /KAFKA-21298/);
  assert.match(current.notice, /37\/48.*38\/48/);
});

type Model = Parameters<typeof createSession>[2];

/** A session whose draws are counted; `model` fakes the local model. */
function counted(store: ReturnType<typeof fixture>['store'], model: Model = null) {
  let current!: ViewModel;
  let draws = 0;
  const act = createSession(store, (vm) => { current = vm; draws += 1; }, model);
  return { act, vm: () => current, draws: () => draws };
}

function localReplay(answers: (b: ViewModel['state']['active']) => ViewModel['state']['active']): Model {
  const b = recordedVersion('B');
  return async () => ({
    suggest: async () => b.skill + ' Proposed line.',
    replay: async (_active, skill) => ({ ...answers(b), id: 'local-1', source: 'local', skill }),
  });
}

test('a loaded proposal and its edited draft come back after reload', async () => {
  const { store } = fixture();
  const first = counted(store);
  await first.act({ type: 'load', id: 'C' });
  await first.act({ type: 'draft', skill: 'Edited C' });
  const again = counted(store);
  assert.equal(again.vm().candidate?.id, 'C');
  assert.equal(again.vm().report?.after, 35);
  assert.equal(again.vm().draft, 'Edited C');
});

test('a draft is saved without a redraw, so the editor keeps its text', async () => {
  const { store } = fixture();
  const session = counted(store);
  const before = session.draws();
  await session.act({ type: 'draft', skill: 'Half typed' });
  await session.act({ type: 'draft', skill: 'Half typed line' });
  assert.equal(session.draws(), before);
  assert.equal(counted(store).vm().draft, 'Half typed line');
});

test('edited instructions block approval and rejection, also after reload', async () => {
  const { store } = fixture();
  const first = counted(store);
  await first.act({ type: 'draft', skill: 'Edited B' });
  await first.act({ type: 'approve', reason: 'Reviewed' });
  assert.match(first.vm().error, /replay/i);
  const again = counted(store);
  await again.act({ type: 'reject', reason: 'No' });
  assert.match(again.vm().error, /replay/i);
  assert.equal(again.vm().state.history.length, 0);
  assert.equal(again.vm().state.active.id, 'A');
});

test('discard redraws with the evaluated candidate, or the active instructions without one', async () => {
  const { store } = fixture();
  const session = counted(store);
  await session.act({ type: 'load', id: 'C' });
  await session.act({ type: 'draft', skill: 'Edited C' });
  const before = session.draws();
  await session.act({ type: 'discard' });
  assert.equal(session.draws(), before + 1);
  assert.equal(session.vm().draft, recordedVersion('C').skill);
  assert.equal(counted(store).vm().draft, recordedVersion('C').skill);
  await session.act({ type: 'reject', reason: 'Breaks 21244' });
  await session.act({ type: 'draft', skill: 'Edited A' });
  await session.act({ type: 'discard' });
  assert.equal(session.vm().draft, recordedVersion('A').skill);
  assert.equal(counted(store).vm().draft, recordedVersion('A').skill);
});

test('a generated proposal survives reload and the replay still names its examples', async () => {
  const { store } = fixture();
  const model = localReplay((b) => b);
  const first = counted(store, model);
  await first.act({ type: 'correct', correction: { issueKey: 'KAFKA-21298', team: 'streams', reason: 'Streams runtime' } });
  await first.act({ type: 'suggest' });
  const generated = first.vm().draft;
  const again = counted(store, model);
  assert.equal(again.vm().draft, generated);
  assert.equal(again.vm().candidate, null);
  await again.act({ type: 'replay', skill: generated });
  assert.match(again.vm().notice, /KAFKA-21298/);
});

test('a replayed local proposal survives reload and can still be decided', async () => {
  const { store } = fixture();
  const first = counted(store, localReplay((b) => b));
  await first.act({ type: 'replay', skill: 'Local skill' });
  assert.equal(first.vm().candidate?.source, 'local');
  const again = counted(store);
  assert.equal(again.vm().candidate?.id, 'local-1');
  assert.equal(again.vm().draft, 'Local skill');
  assert.equal(again.vm().report?.after, 39);
  await again.act({ type: 'approve', reason: 'Reviewed' });
  assert.equal(again.vm().error, '');
  assert.equal(counted(store).vm().state.active.id, 'local-1');
});

test('a rejected proposal stays rejected after reload', async () => {
  const { store } = fixture();
  const first = counted(store);
  await first.act({ type: 'reject', reason: 'Not convinced' });
  const again = counted(store);
  assert.equal(again.vm().candidate, null);
  assert.equal(again.vm().state.active.id, 'A');
  assert.equal(again.vm().draft, recordedVersion('A').skill);
});

test('a stopped replay leaves no result after reload', async () => {
  const { store } = fixture();
  const first = counted(store, async () => ({
    suggest: async () => 'unused',
    replay: (_active, _skill, signal) => new Promise((_, fail) => signal.addEventListener('abort', () => fail(signal.reason))),
  }));
  const pending = first.act({ type: 'replay', skill: 'Stopped skill' });
  await Promise.resolve();
  await first.act({ type: 'stop' });
  await pending;
  const again = counted(store);
  assert.equal(again.vm().candidate, null);
  assert.equal(again.vm().report, null);
  assert.equal(again.vm().draft, 'Stopped skill');
});

test('a stored candidate that is incomplete or forged is not shown', () => {
  const { store } = fixture();
  const b = recordedVersion('B');
  const partial = { ...b, id: 'local-2', source: 'local', answers: { 'KAFKA-21298': 'streams' } };
  store.write(JSON.stringify({ ...initialState(), workspace: { candidate: partial, draft: 'Typed', examples: [] } }));
  assert.equal(counted(store).vm().candidate, null);
  assert.equal(counted(store).vm().draft, 'Typed');
  const forged = { ...b, answers: { ...b.answers, 'KAFKA-21244': 'streams' } };
  store.write(JSON.stringify({ ...initialState(), workspace: { candidate: forged, draft: b.skill, examples: [] } }));
  assert.equal(counted(store).vm().candidate, null);
});

test('data saved before drafts existed keeps its decisions and corrections', async () => {
  const { store } = fixture();
  const old = counted(store);
  await old.act(protect);
  await old.act({ type: 'reject', reason: 'Protect the coordinator route' });
  const legacy = JSON.parse(store.read()!);
  delete legacy.workspace;
  store.write(JSON.stringify(legacy));
  const again = counted(store);
  assert.equal(again.vm().candidate, null);
  assert.equal(again.vm().draft, recordedVersion('A').skill);
  await again.act({ type: 'draft', skill: 'Edited A' });
  const kept = counted(store).vm().state;
  assert.equal(kept.history.length, 1);
  assert.deepEqual(kept.corrections.map((c) => c.issueKey), ['KAFKA-21244']);
});

test('a draft from a stale tab does not overwrite the other tab and says so', async () => {
  const { store } = fixture();
  const first = counted(store);
  const second = counted(store);
  await first.act(protect);
  const before = second.draws();
  await second.act({ type: 'draft', skill: 'Stale edit' });
  await second.act({ type: 'draft', skill: 'Stale edit 2' });
  assert.match(second.vm().error, /another tab/);
  assert.equal(second.draws(), before + 1);
  assert.equal(counted(store).vm().state.corrections.length, 1);
});

test('a storage failure on a draft is shown', async () => {
  const { store } = fixture();
  const session = counted(store);
  store.write = () => { throw new Error('Storage full'); };
  await session.act({ type: 'draft', skill: 'Lost' });
  assert.match(session.vm().error, /Storage full/);
});

test('a failed save keeps the previous proposal and draft', async () => {
  const { store } = fixture();
  const session = counted(store);
  const write = store.write;
  store.write = () => { throw new Error('Storage full'); };
  await session.act({ type: 'load', id: 'C' });
  assert.match(session.vm().error, /Storage full/);
  assert.equal(session.vm().candidate?.id, 'B');
  store.write = write;
  assert.equal(counted(store).vm().candidate?.id, 'B');
});

test('a failed suggestion leaves the proposal available for review', async () => {
  const { store } = fixture();
  let current!: ViewModel;
  const act = createSession(store, (vm) => { current = vm; }, async () => ({
    suggest: async () => { throw new Error('Model unavailable'); },
    replay: async () => { throw new Error('Unexpected replay'); },
  }));
  await act(protect);
  await act({ type: 'suggest' });
  assert.equal(current.candidate?.id, 'B');
  assert.equal(current.error, 'Model unavailable');
  assert.deepEqual(current.report?.conflicts, ['KAFKA-21244']);
});

test('a pattern draft replaces the preloaded result without changing the agent and keeps its evidence', async () => {
  const { open, view, store } = fixture();
  const act = open();
  await act(protect);
  const skill = 'A proposed instruction';
  await act({ type: 'pattern', skill, keys: [protect.correction.issueKey] });
  open();
  assert.equal(view().draft, skill);
  assert.equal(view().candidate, null);
  assert.equal(view().state.active.id, 'A');
  assert.deepEqual(JSON.parse(store.read()!).workspace.examples, ['KAFKA-21244']);
  await act({ type: 'approve', reason: 'Too early' });
  assert.equal(view().state.active.id, 'A');
});

// Recovery: what a tab keeps apart after a conflict, a stop, a failure or a reload (AUDIT-UX.md, three high priorities).

function tabStore() {
  let value: string | null = null;
  return { read: () => value, write: (next: string) => { value = next; } };
}

type Panel = ReturnType<typeof import('./recovery.ts').describe>;

function tab(store: ReturnType<typeof fixture>['store'], own = tabStore(), model: Model = null) {
  let current!: ViewModel;
  let panel: Panel = null;
  const act = createSession(store, (vm) => { current = vm; }, model, { tab: own, showRecovery: (view) => { panel = view; } });
  return { act, vm: () => current, panel: () => panel, own };
}

const steps = (panel: Panel) => panel?.steps.map((s) => s.step) ?? [];

/** A replay that answers `upTo` tickets, then waits for `finish` (or fails with `failure`). */
function slowReplay(upTo: number, failure?: string) {
  let finish!: () => void;
  const calls: string[] = [];
  const model: Model = async () => ({
    suggest: async () => 'unused',
    replay: (_active, skill, signal, progress) => new Promise((done, fail) => {
      calls.push(skill);
      for (let i = 1; i <= upTo; i++) progress(i);
      if (failure) return fail(new Error(failure));
      signal.addEventListener('abort', () => fail(signal.reason));
      finish = () => done({ ...recordedVersion('B'), id: 'local-9', source: 'local', skill });
    }),
  });
  return { model, finish: () => finish(), calls };
}

test('a replay finished in a stale tab keeps its answers and the other tab draft apart, and stays blocked by new references', async () => {
  const { store } = fixture();
  const first = tab(store);
  const replay = slowReplay(49);
  const second = tab(store, tabStore(), replay.model);
  const pending = second.act({ type: 'replay', skill: 'Tab 2 skill' });
  await Promise.resolve();
  await first.act(protect);
  await first.act({ type: 'draft', skill: 'Tab 1 draft' });
  await new Promise((r) => setTimeout(r));
  replay.finish();
  await pending;
  assert.match(second.vm().error, /another tab/);
  assert.equal(second.vm().state.active.id, 'A');
  assert.deepEqual(steps(second.panel()), ['sync']);
  const saved = JSON.parse(store.read()!);
  assert.equal(saved.corrections.length, 1);
  assert.equal(saved.workspace.draft, 'Tab 1 draft');

  await second.act({ type: 'sync' });
  assert.equal(second.vm().draft, 'Tab 1 draft');
  assert.equal(second.vm().state.corrections.length, 1);
  assert.deepEqual(steps(second.panel()), ['review', 'dismiss']);
  await second.act({ type: 'recover', step: 'review' });
  assert.equal(second.vm().candidate?.id, 'local-9');
  assert.equal(second.vm().draft, 'Tab 2 skill');
  assert.deepEqual(second.vm().report?.conflicts, ['KAFKA-21244']);
  assert.ok(steps(second.panel()).includes('restore-draft'));
  await second.act({ type: 'approve', reason: 'Accept the risk' });
  assert.match(second.vm().error, /KAFKA-21244/);
  assert.equal(tab(store).vm().state.active.id, 'A');
  await second.act({ type: 'recover', step: 'restore-draft' });
  assert.equal(second.vm().draft, 'Tab 1 draft');
  assert.equal(second.vm().candidate?.id, 'local-9');
});

test('edits typed in a stale tab are kept apart and restored after loading the latest decisions', async () => {
  const { store } = fixture();
  const first = tab(store);
  const second = tab(store);
  await first.act(protect);
  await second.act({ type: 'draft', skill: 'Stale edit' });
  await second.act({ type: 'draft', skill: 'Stale edit 2' });
  assert.equal(JSON.parse(store.read()!).corrections.length, 1);
  await second.act({ type: 'sync' });
  assert.equal(second.vm().error, '');
  assert.equal(second.vm().state.corrections.length, 1);
  assert.deepEqual(steps(second.panel()), ['restore-draft', 'dismiss']);
  await second.act({ type: 'recover', step: 'restore-draft' });
  assert.equal(second.vm().draft, 'Stale edit 2');
  assert.equal(tab(store).vm().draft, 'Stale edit 2');
});

test('a stopped replay keeps the last complete result apart, approves nothing and can be resumed', async () => {
  const { store } = fixture();
  const replay = slowReplay(12);
  const own = tabStore();
  const session = tab(store, own, replay.model);
  const pending = session.act({ type: 'replay', skill: 'Stopped skill' });
  await new Promise((r) => setTimeout(r));
  await session.act({ type: 'stop' });
  await pending;
  assert.equal(session.vm().candidate, null);
  assert.match(session.panel()!.title, /stopped/i);
  assert.match(session.panel()!.summary, /12 of 49/);
  assert.deepEqual(steps(session.panel()), ['resume', 'review', 'dismiss']);
  await session.act({ type: 'approve', reason: 'Too early' });
  assert.equal(session.vm().state.history.length, 0);

  const again = tab(store, own, replay.model);
  assert.match(again.panel()!.title, /stopped/i);
  await again.act({ type: 'recover', step: 'review' });
  assert.equal(again.vm().candidate?.id, 'B');
  assert.equal(again.vm().report?.after, 39);
  assert.ok(steps(again.panel()).includes('restore-draft'));
  const resumed = again.act({ type: 'recover', step: 'resume' });
  await new Promise((r) => setTimeout(r));
  assert.equal(again.vm().busy, 'replay');
  assert.equal(again.panel(), null);
  replay.finish();
  await resumed;
  assert.deepEqual(replay.calls, ['Stopped skill', 'Stopped skill']);
  assert.equal(again.vm().candidate?.id, 'local-9');
  assert.equal(again.vm().draft, 'Stopped skill');
  assert.equal(again.panel(), null);
});

test('a replay failing at ticket 45 reports it, keeps the previous result and resumes', async () => {
  const { store } = fixture();
  const failing = slowReplay(44, 'unreadable_answer: KAFKA-21300 answered "?"');
  const session = tab(store, tabStore(), failing.model);
  await session.act({ type: 'replay', skill: 'Edited skill' });
  assert.match(session.vm().error, /KAFKA-21300/);
  assert.equal(session.vm().candidate?.id, 'B');
  assert.match(session.panel()!.summary, /44 of 49.*KAFKA-21300/);
  // The previous complete report is shown again; the failed instructions wait in the panel.
  assert.equal(session.vm().draft, recordedVersion('B').skill);
  assert.equal(session.vm().report?.after, 39);
  assert.deepEqual(steps(session.panel()), ['resume', 'dismiss']);
  assert.deepEqual(failing.calls, ['Edited skill']);
});

test('reloading during a replay reports the interruption and what is still saved', async () => {
  const { store } = fixture();
  const own = tabStore();
  const replay = slowReplay(12);
  const session = tab(store, own, replay.model);
  await session.act({ type: 'draft', skill: 'Edited skill' });
  void session.act({ type: 'replay', skill: 'Edited skill' });
  await new Promise((r) => setTimeout(r));
  const reloaded = tab(store, own, replay.model);
  const panel = reloaded.panel()!;
  assert.match(panel.title, /interrupted by a reload/);
  assert.match(panel.summary, /12 of 49/);
  assert.ok(panel.kept.some((line) => /version B, 39\/49/.test(line)));
  assert.ok(panel.kept.some((line) => /instructions it was replaying/.test(line)));
  assert.ok(panel.lost.some((line) => /12 answers/.test(line)));
  assert.deepEqual(steps(panel), ['resume', 'review', 'dismiss']);
  assert.equal(reloaded.vm().busy, null);
  assert.equal(reloaded.vm().draft, 'Edited skill');
  assert.equal(reloaded.vm().candidate?.id, 'B');
  const offline = tab(store, own);
  assert.deepEqual(steps(offline.panel()), ['review', 'dismiss']);
  await offline.act({ type: 'dismiss' });
  assert.equal(offline.panel(), null);
  assert.equal(tab(store, own).panel(), null);
});

test('replaying instructions whose complete replay is kept reuses it without the model', async () => {
  const { store } = fixture();
  const first = tab(store);
  const replay = slowReplay(49);
  const second = tab(store, tabStore(), replay.model);
  const pending = second.act({ type: 'replay', skill: 'Tab 2 skill' });
  await Promise.resolve();
  await first.act({ type: 'draft', skill: 'Tab 1 draft' });
  await new Promise((r) => setTimeout(r));
  replay.finish();
  await pending;
  await second.act({ type: 'sync' });
  await second.act({ type: 'replay', skill: 'Tab 2 skill' });
  assert.deepEqual(replay.calls, ['Tab 2 skill']);
  assert.equal(second.vm().candidate?.id, 'local-9');
  assert.match(second.vm().notice, /Reused/);
  assert.equal(second.panel(), null);
});

test('resuming after reload sends only the handle of the interrupted replay to the local service', async () => {
  const { store } = fixture();
  const own = tabStore();
  const seen: (string | undefined)[] = [];
  const model: Model = async () => ({
    suggest: async () => 'unused',
    replay: async (_active, skill, _signal, progress, resume) => {
      seen.push(resume);
      if (!resume) {
        progress(44, 'checkpoint-44');
        throw new Error('Interrupted');
      }
      return { ...recordedVersion('B'), id: 'local-9', source: 'local', skill };
    },
  });
  await tab(store, own, model).act({ type: 'replay', skill: 'Edited' });
  const again = tab(store, own, model);
  assert.match(again.panel()!.steps[0]!.label, /Resume/);
  assert.deepEqual(again.panel()!.lost, []);
  await again.act({type:'recover', step:'resume'});
  assert.deepEqual(seen,[undefined,'checkpoint-44']);
  assert.equal(again.vm().candidate?.skill,'Edited');
  assert.equal(again.panel(), null);
});
