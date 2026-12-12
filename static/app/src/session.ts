import { recordedRouting } from './routing-data.ts';
import { correct, decide, evaluate, forget, initialState, recordedVersion, restoreState } from './decision.ts';
import { asCandidate, describe, emptyRecovery, readRecovery } from './recovery.ts';
import type { Recovery, RecoveryStep, RecoveryView } from './recovery.ts';
import type { Action, AgentState, Version, ViewModel } from './takeover-types.ts';

interface MemoryStore {
  read(): string | null;
  write(value: string): void;
}

/** Workspace actions, plus the recovery panel's steps (takeover.ts mounts that panel outside the workspace). */
export type SessionAction = Action | { type: 'recover'; step: SavedStep } | { type: 'sync' } | { type: 'dismiss' };
type SavedStep = Exclude<RecoveryStep, 'sync' | 'dismiss'>;

/** The panel's step as an action: loading other tabs' decisions and dismissing save nothing shared. */
export const stepAction = (step: RecoveryStep): SessionAction =>
  step === 'sync' ? { type: 'sync' } : step === 'dismiss' ? { type: 'dismiss' } : { type: 'recover', step };

interface Options {
  /** This tab's own store (sessionStorage): what it keeps apart survives a reload of this tab only. */
  tab?: MemoryStore;
  showRecovery?: (view: RecoveryView | null) => void;
  transient?: boolean;
}

class ConflictError extends Error {
  constructor() {
    super('Decisions changed in another tab. Nothing was overwritten. Load the latest decisions to continue.');
  }
}

function memoryStore(): MemoryStore {
  let value: string | null = null;
  return { read: () => value, write: (next) => { value = next; } };
}

type LocalModel = () => Promise<Pick<typeof import('./proposal.ts'), 'suggest' | 'replay'>>;

/** What is under review, saved next to the decisions so a reload resumes it. Grants nothing: re-checked on restore. */
interface Workspace {
  candidate: Version | null;
  draft: string;
  examples: string[];
}

function exampleSummary(examples: string[], active: Version, result: Version) {
  const others = recordedRouting.cases.filter((ticket) => !examples.includes(ticket.issueKey));
  const score = (version: Version) => others.filter((ticket) => version.answers[ticket.issueKey] === ticket.jira).length;
  const names = examples.length > 3 ? examples.length + ' examples' : examples.join(', ');
  const prefix = 'The suggestion used ' + names + '.';
  if (!others.length) return prefix + ' All tickets were supplied to the model.';
  return prefix + ' Jira agreement on the other tickets: ' +
    score(active) + '/' + others.length + ' → ' + score(result) + '/' + others.length + '.';
}

const isString = (x: unknown): x is string => typeof x === 'string';

/** Data saved before drafts existed has no workspace: first visit gets B preloaded, later ones nothing. */
function restoreWorkspace(raw: string | null, state: AgentState): Workspace {
  let saved: Record<string, unknown> = {};
  try {
    const data: unknown = raw === null ? null : JSON.parse(raw);
    const workspace = (data as { workspace?: unknown } | null)?.workspace;
    if (typeof workspace === 'object' && workspace !== null) saved = workspace as Record<string, unknown>;
  } catch { /* restoreState already falls back to the initial state */ }
  if (!('candidate' in saved)) {
    const candidate = state.history.length ? null : recordedVersion('B');
    return { candidate, draft: candidate?.skill ?? state.active.skill, examples: [] };
  }
  const candidate = asCandidate(state, saved.candidate);
  const draft = isString(saved.draft) ? saved.draft : candidate?.skill ?? state.active.skill;
  const examples = Array.isArray(saved.examples) ? saved.examples.filter(isString) : [];
  return { candidate, draft, examples };
}

export function createSession(store: MemoryStore, show: (view: ViewModel) => void, model: LocalModel | null, options: Options = {}) {
  const { tab = memoryStore(), showRecovery = () => {}, transient = false } = options;
  let raw = store.read();
  let state = restoreState(raw);
  let { candidate, draft, examples } = restoreWorkspace(raw, state);
  let job: AbortController | null = null;
  let busy: ViewModel['busy'] = null;
  let progress = 0;
  let error = '';
  let notice = '';
  let conflict = false;
  let recovery = readRecovery(readTab(), state);
  keep({});

  function readTab() {
    try {
      return tab.read();
    } catch {
      return null;
    }
  }

  /** Best effort: if this tab cannot write, what it keeps apart lasts until reload. */
  function keep(next: Partial<Recovery>) {
    recovery = { ...recovery, ...next };
    try {
      tab.write(JSON.stringify(recovery));
    } catch { /* kept in memory */ }
  }

  /** A complete replay of `skill` already kept here: replaying the same instructions again reuses it. */
  function keptReplay(skill: string) {
    const result = recovery.result;
    return result?.source === 'local' && result.skill === skill ? result : null;
  }

  function draw() {
    const report = candidate ? evaluate(state, candidate) : null;
    show({ state, candidate, report, draft, examples, localAvailable: !!model, busy, progress, error, notice });
    const skill = recovery.replay?.skill;
    showRecovery(describe({
      recovery, conflict, busy: !!busy, state, candidate, draft, transient,
      canReplay: !!skill && (!!model || !!keptReplay(skill)),
    }));
  }

  /** Writes the decisions and the workspace together, unless another tab wrote since this one last read or wrote. */
  function commit() {
    if (store.read() !== raw) throw new ConflictError();
    const workspace: Workspace = { candidate, draft, examples };
    const value = JSON.stringify({ ...state, workspace });
    store.write(value);
    raw = value;
  }

  function select(version: Version | null) {
    examples = [];
    candidate = version;
    draft = version?.skill ?? state.active.skill;
  }

  /** Edited instructions differ from what they would fall back to: the evaluated candidate's, or the active ones. */
  const edited = (text: string, base: Version | null) => text !== (base?.skill ?? state.active.skill);

  function apply(action: Exclude<Action, { type: 'suggest' | 'replay' | 'stop' | 'draft' }>) {
    switch (action.type) {
      case 'pattern':
        select(null);
        draft = action.skill;
        examples = [...action.keys];
        notice = 'Draft saved. The active agent has not changed.';
        break;
      case 'load':
        select(recordedVersion(action.id));
        break;
      case 'discard':
        examples = [];
        draft = candidate?.skill ?? state.active.skill;
        break;
      case 'correct':
        state = correct(state, action.correction);
        notice = 'Saved. Future proposals must respect your choice for ' + action.correction.issueKey + '.';
        break;
      case 'forget':
        state = forget(state, action.issueKey);
        notice = 'Using the historical Jira decision for ' + action.issueKey + '.';
        break;
      case 'reset':
        state = initialState();
        select(recordedVersion('B'));
        notice = 'Local demo reset.';
        break;
      case 'approve':
      case 'reject':
        if (!candidate) throw new Error('Review a completed replay first.');
        if (draft !== candidate.skill) throw new Error('The edited instructions have not been replayed. Replay them, or discard the edits.');
        state = decide(state, candidate, action.type, action.reason);
        select(null);
        notice = action.type === 'approve'
          ? 'Approved. The new instructions are active in this browser.'
          : 'Rejected. The current agent stays active.';
        break;
    }
  }

  /** Panel steps that change the shared workspace; they are saved like any other action. */
  async function recover(step: SavedStep): Promise<boolean> {
    if (step === 'resume') {
      if (!recovery.replay) throw new Error('No replay to resume.');
      return run({ type: 'replay', skill: recovery.replay.skill }, recovery.replay);
    }
    if (step === 'review') {
      const target = recovery.result ?? candidate;
      if (!target) throw new Error('No complete result is kept.');
      if (edited(draft, target) && edited(draft, null)) keep({ draft });
      if (target !== candidate) select(target);
      else draft = target.skill;
      notice = 'Showing the last complete result. It is compared with the current decisions.';
      return false;
    }
    if (recovery.draft === null) throw new Error('No edited instructions are kept.');
    const shown = draft;
    draft = recovery.draft;
    keep({ draft: edited(shown, candidate) ? shown : null });
    notice = 'Edited instructions restored. Replay them before any decision.';
    return false;
  }

  /** Resolves true when a replay produced a complete candidate, false when it was stopped. */
  async function run(action: Extract<Action, { type: 'suggest' | 'replay' }>, resume?: Recovery['replay']): Promise<boolean> {
    const cached = action.type === 'replay' ? keptReplay(action.skill) : null;
    if (!model && !cached) throw new Error('Local inference is available in development only.');
    const current = new AbortController();
    const previous = candidate;
    job = current;
    progress = resume?.checkpoint ? resume.done : 0;
    busy = action.type;
    candidate = null;
    if (action.type === 'replay') {
      draft = action.skill;
      // Marked before the first answer: a reload from now on is reported as an interruption.
      keep({ replay: { skill: action.skill, checkpoint: resume?.checkpoint, done: progress, outcome: 'running', message: '' }, result: cached ?? previous ?? recovery.result });
    }
    draw();
    try {
      if (action.type === 'suggest') {
        const service = await model!();
        current.signal.throwIfAborted();
        const proposed = await service.suggest(state.active, state.corrections, current.signal);
        current.signal.throwIfAborted();
        examples = state.corrections.map((c) => c.issueKey);
        draft = proposed;
        notice = 'Proposal ready. Review the instructions and replay them before approval.';
        return false;
      }
      const result = cached ?? await (await model!()).replay(state.active, draft, current.signal, (done, checkpoint) => {
        if (job !== current) return;
        progress = done;
        if (recovery.replay) keep({ replay: { ...recovery.replay, done, checkpoint } });
        draw();
      }, resume?.checkpoint);
      current.signal.throwIfAborted();
      evaluate(state, result);
      if (examples.length) notice = exampleSummary(examples, state.active, result);
      else if (cached) notice = 'Reused the complete replay kept in this tab. It is compared with the current decisions.';
      candidate = result;
      return true;
    } catch (failure) {
      if (current.signal.aborted) return false;
      if (action.type === 'replay' && recovery.replay) {
        keep({ replay: { ...recovery.replay, outcome: 'failed', message: message(failure) } });
      }
      throw failure;
    } finally {
      if (job === current) {
        job = null;
        busy = null;
      }
    }
  }

  const message = (failure: unknown) => failure instanceof Error ? failure.message : 'The action could not be completed.';

  /** Re-reads what other tabs saved. What this tab kept apart stays in the panel. */
  function sync() {
    raw = store.read();
    state = restoreState(raw);
    ({ candidate, draft, examples } = restoreWorkspace(raw, state));
    conflict = false;
    notice = 'Loaded the latest decisions. What this tab kept is listed above.';
  }

  draw();
  return async function act(action: SessionAction) {
    if (job && action.type !== 'stop') return;
    if (action.type === 'draft') {
      // The editor already shows the text: redraw only to report a failed save, once per message.
      draft = action.skill;
      try {
        commit();
      } catch (failure) {
        if (failure instanceof ConflictError) {
          conflict = true;
          keep({ draft: action.skill });
        }
        if (error === message(failure)) return;
        error = message(failure);
        draw();
      }
      return;
    }
    error = '';
    notice = '';
    if (action.type === 'sync' || action.type === 'dismiss') {
      if (action.type === 'sync') sync();
      else keep(emptyRecovery());
      draw();
      return;
    }
    // A synchronous action that cannot be saved changes nothing, so a failed save never activates anything.
    const before = { state, candidate, draft, examples };
    let replayed = false;
    try {
      if (action.type === 'stop') {
        job?.abort();
        job = null;
        busy = null;
        notice = 'Stopped. No change to the active agent.';
        if (recovery.replay?.outcome === 'running') keep({ replay: { ...recovery.replay, outcome: 'stopped' } });
      } else if (action.type === 'suggest' || action.type === 'replay') {
        replayed = await run(action);
      } else if (action.type === 'recover') {
        replayed = await recover(action.step);
      } else {
        apply(action);
      }
      commit();
      // Settled: a saved replay or decision supersedes what was kept; a reset drops everything.
      if (action.type === 'reset') keep(emptyRecovery());
      else if (replayed || action.type === 'approve' || action.type === 'reject') keep({ replay: null, result: null });
    } catch (failure) {
      if (failure instanceof ConflictError) {
        conflict = true;
        // Kept apart in this tab: the new complete replay and the edited text. The other tab's decisions stay as saved.
        const result = replayed ? candidate : null;
        keep({
          draft: result?.skill === draft || !edited(draft, before.candidate) ? recovery.draft : draft,
          result: result ?? recovery.result,
          replay: result && recovery.replay ? { ...recovery.replay, done: recordedRouting.cases.length, outcome: 'conflict' } : recovery.replay,
        });
      }
      ({ state, candidate, draft, examples } = before);
      notice = '';
      error = message(failure);
    }
    draw();
  };
}
