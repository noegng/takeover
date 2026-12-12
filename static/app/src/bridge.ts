import { describeError, parseReplayResult, type ReplayRequest, type ReplayResult } from './contract.ts';

export type RunOutcome = { ok: true; result: ReplayResult } | { ok: false; message: string };

/**
 * `@forge/bridge` throws while it is being imported when the page is not inside Jira,
 * so it is loaded on demand: the page still renders and can explain what is missing.
 */
export async function runReplay(request: ReplayRequest): Promise<RunOutcome> {
  let invoke: typeof import('@forge/bridge').invoke;
  try {
    ({ invoke } = await import('@forge/bridge'));
  } catch {
    return {
      ok: false,
      message: 'This page is not running inside Jira, so there is no backend to call. Open it from the app in Jira, or tunnel it with forge tunnel.',
    };
  }
  try {
    const parsed = parseReplayResult(await invoke('runReplay', request));
    return parsed.ok ? parsed : { ok: false, message: parsed.message };
  } catch (error) {
    return { ok: false, message: describeError(error) };
  }
}
