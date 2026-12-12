import { parseReplayResult, type ReplayRequest } from './contract.ts';
import type { RunOutcome } from './bridge.ts';

/** Only `npm run dev` serves this route (vite.config.ts); it reaches the model on 127.0.0.1 and nothing else. */
export const localRunAvailable = import.meta.env.DEV;

export async function runLocal(request: ReplayRequest): Promise<RunOutcome> {
  try {
    const response = await fetch('/__local-replay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ issueKey: request.issueKey, skills: request.skills }),
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      const error = (body as { error?: unknown } | null)?.error;
      return { ok: false, message: typeof error === 'string' ? error : `The local run failed (HTTP ${response.status}).` };
    }
    const parsed = parseReplayResult(body);
    return parsed.ok ? parsed : { ok: false, message: parsed.message };
  } catch {
    return { ok: false, message: 'The local dev server did not answer. Start it with npm run dev.' };
  }
}
