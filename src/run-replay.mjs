/**
 * `runReplay`: read a Jira issue as the current user, rewind it to `cutoff`, mask it, and run two
 * skills on the same masked input.
 *
 *   payload: { issueKey, cutoff, skills: [string, string] }
 *   result:  { input, decisions: [string, string] }     — or a thrown RunReplayError
 *
 * 0 € by default: unless the deployment sets SKILL_REPLAY_ALLOW_BILLED=true (see forge-adapter.mjs), a valid
 * request is refused with `billing_disabled` before any Jira read or model call. A box ticked in the UI is not
 * the developer's consent to be billed.
 *
 * Fail closed: any doubt (denied, hidden, truncated or inconsistent history, model failure) throws.
 * There is no partial result and nothing is ever invented.
 */
import { JiraReadError, readIssueSnapshot } from './jira-reader.mjs';
import { ReplayError, parseTimestamp, replayAt } from './replay.mjs';
import { maskForDecision } from './mask.mjs';
import { DEFAULT_MODEL, SkillError, runSkills } from './skills.mjs';

export const MAX_SKILL_LENGTH = 10_000;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const PAYLOAD_KEYS = ['issueKey', 'cutoff', 'skills'];
const MAX_MESSAGE_LENGTH = 240;

/** Forge shows a resolver's thrown message to the UI, prefixed and possibly truncated: keep it short and coded. */
export class RunReplayError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`.slice(0, MAX_MESSAGE_LENGTH));
    this.name = 'RunReplayError';
    this.code = code;
  }
}

const invalid = (message) => new RunReplayError('invalid_input', message);
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function parsePayload(payload, nowMs) {
  if (!isObject(payload)) throw invalid('Send an object with issueKey, cutoff and skills.');
  const extra = Object.keys(payload).filter((key) => !PAYLOAD_KEYS.includes(key));
  if (extra.length > 0) throw invalid(`Unexpected field: ${extra.join(', ').slice(0, 60)}.`);

  const { issueKey, cutoff, skills } = payload;
  if (typeof issueKey !== 'string' || !ISSUE_KEY.test(issueKey)) throw invalid('issueKey must be a Jira key such as PROJ-123.');
  if (typeof cutoff !== 'string') throw invalid('cutoff must be an ISO 8601 time with a time zone.');
  if (!Array.isArray(skills) || skills.length !== 2) throw invalid('skills must be exactly two texts.');
  skills.forEach((skill, i) => {
    if (typeof skill !== 'string' || skill.trim() === '') throw invalid(`Skill ${i + 1} must be non-empty text.`);
    if (skill.length > MAX_SKILL_LENGTH) throw invalid(`Skill ${i + 1} is over ${MAX_SKILL_LENGTH} characters.`);
  });

  let cutoffMs;
  try {
    cutoffMs = parseTimestamp(cutoff, 'cutoff');
  } catch (error) {
    if (error instanceof ReplayError) throw invalid('cutoff must be an ISO 8601 time with a time zone, for example 2026-03-03T11:00:00Z.');
    throw error;
  }
  if (cutoffMs > nowMs) throw new RunReplayError('cutoff_in_future', 'The cutoff is in the future.');
  return { issueKey, cutoff, skills };
}

function normalize(error) {
  if (error instanceof RunReplayError) return error;
  if (error instanceof JiraReadError || error instanceof ReplayError || error instanceof SkillError) {
    return new RunReplayError(error.code, error.message);
  }
  console.error(`runReplay: unexpected ${error?.name ?? typeof error}`); // name only: never log ticket data
  return new RunReplayError('internal_error', 'Unexpected failure. Nothing was returned.');
}

/**
 * @param {unknown} payload untrusted, from the UI
 * @param {object} deps
 * @param {(path: string) => Promise<{status: number, json(): Promise<unknown>}>} deps.requestJira acts as the current user
 * @param {Function} deps.chat `chat` from @forge/llm
 * @param {() => number} [deps.now] epoch ms
 * @param {string} [deps.model]
 * @param {boolean} [deps.allowBilled] only `true` lets a request reach the model
 * @returns {Promise<{input: {asOf: string, summary: string, issueType: string, status: string}, decisions: [string, string]}>}
 */
export async function runReplay(payload, { requestJira, chat, now = Date.now, model = DEFAULT_MODEL, allowBilled = false }) {
  try {
    const { issueKey, cutoff, skills } = parsePayload(payload, now());
    if (allowBilled !== true) {
      throw new RunReplayError('billing_disabled', 'Billed model calls are off for this app (0 € mode). Nothing was read or run.');
    }
    const snapshot = await readIssueSnapshot(issueKey, { requestJira });
    const input = maskForDecision(replayAt(snapshot, cutoff, { strict: true }));
    const decisions = await runSkills({ chat, model, skills, input });
    return { input, decisions };
  } catch (error) {
    throw normalize(error);
  }
}
