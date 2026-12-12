import { recordedRouting } from './routing-data.ts';
import type { Correction, Version } from './takeover-types.ts';

/**
 * Dev only (proposal-plugin.ts serves /__proposal under `npm run dev`): the free 7 B model on 127.0.0.1 suggests a
 * skill from the corrections, then replays a skill on the 49 recorded cases. Throws rather than return anything partial.
 */
const NO_SERVER = 'The local dev server did not answer. Start it with npm run dev.';
const keys = recordedRouting.cases.map((c) => c.issueKey);
const labels: readonly string[] = recordedRouting.labels;

async function post(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/__proposal/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw new Error(NO_SERVER, { cause: error });
  }
  if (!response.ok) throw new Error(errorOf(await response.json().catch(() => null)) ?? `The local run failed (HTTP ${response.status}).`);
  return response;
}

function errorOf(body: unknown): string | null {
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === 'string' ? error : null;
}

/** The full, editable skill suggested from the corrections (the active one plus one line). */
export async function suggest(active: Version, corrections: Correction[], signal: AbortSignal): Promise<string> {
  const body = {
    skill: active.skill,
    // What the active agent answered on each corrected ticket; nothing about the other cases.
    corrections: corrections.map((c) => ({ ...c, current: active.answers[c.issueKey] })),
  };
  const result: unknown = await (await post('suggest', body, signal)).json();
  const skill = (result as { skill?: unknown } | null)?.skill;
  if (typeof skill !== 'string' || !skill.trim()) throw new Error('The local suggestion was unreadable.');
  return skill;
}

function completeAnswers(value: unknown): Record<string, string> {
  const answers = (value as { answers?: unknown } | null)?.answers;
  if (typeof answers !== 'object' || answers === null) throw new Error('The local replay ended without a candidate.');
  const entries = Object.entries(answers);
  const complete = entries.length === keys.length && keys.every((k) => labels.includes((answers as Record<string, unknown>)[k] as string));
  if (!complete) throw new Error('The local replay returned an incomplete or invalid candidate.');
  return Object.fromEntries(entries) as Record<string, string>;
}

/** Replays `skill` on the 49 recorded cases with the local model. Resolves only with a complete candidate. */
export async function replay(active: Version, skill: string, signal: AbortSignal, progress: (done: number, checkpoint?: string) => void, resume?: string): Promise<Version> {
  const response = await post('replay', { skill, resume }, signal);
  if (!response.body) throw new Error('The local replay sent no data.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let last: unknown = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const parts = buffer.split('\n');
      buffer = parts.pop() ?? '';
      for (const part of parts.filter((p) => p.trim())) {
        last = JSON.parse(part);
        const error = errorOf(last);
        if (error) throw new Error(error);
        const count = (last as { done?: unknown }).done;
        const checkpoint = (last as { checkpoint?: unknown }).checkpoint;
        if (typeof count === 'number') progress(count, typeof checkpoint === 'string' ? checkpoint : undefined);
      }
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error instanceof SyntaxError ? new Error('The local replay sent unreadable data.') : error;
  }
  signal.throwIfAborted();
  // `active` is not sent: the candidate is compared by the decision engine.
  return { id: `local-${new Date().toISOString()}`, skill, source: 'local', answers: completeAnswers(last) };
}
