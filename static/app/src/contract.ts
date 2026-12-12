// Request/response contract of the `runReplay` resolver and the pure form logic around it.
// No DOM, no bridge: this file is unit-tested with `node --test`.

export type SkillPair = [string, string];

export interface ReplayRequest {
  issueKey: string;
  cutoff: string;
  skills: SkillPair;
}

/** What the model saw: the allowlist of repo/src/mask.mjs, nothing more. */
export interface MaskedInput { asOf: string; summary: string; issueType: string; status: string }

export interface ReplayResult {
  input: MaskedInput;
  decisions: [string, string];
}

export interface FormValues {
  issueKey: string;
  cutoff: string;
  skill1: string;
  skill2: string;
}

export type FieldName = keyof FormValues;
export type FieldErrors = Partial<Record<FieldName, string>>;

export type Validation = { ok: true; request: ReplayRequest } | { ok: false; errors: FieldErrors };
export type Parsed = { ok: true; result: ReplayResult } | { ok: false; message: string };

export const MAX_SKILL_LENGTH = 10_000;

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const CUTOFF = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):?(\d{2}))$/;

/** Date.parse rolls 31 February over to March, so check each part against the calendar. */
function isRealCutoff(text: string): boolean {
  const m = CUTOFF.exec(text);
  if (!m) return false;
  const [y, mo, d, h, mi, s, oh, om] = m.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number, number, number];
  const day = new Date(Date.UTC(y, mo - 1, d));
  const sameDay = day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d;
  return sameDay && h <= 23 && mi <= 59 && s <= 59 && oh <= 23 && om <= 59;
}

export function validateForm(values: FormValues): Validation {
  const errors: FieldErrors = {};
  const issueKey = values.issueKey.trim().toUpperCase();
  const cutoff = values.cutoff.trim();

  if (!issueKey) errors.issueKey = 'Enter an issue key, for example PROJ-123.';
  else if (!ISSUE_KEY.test(issueKey)) errors.issueKey = 'Use a Jira key: project letters, a hyphen, then a number, for example PROJ-123.';

  if (!cutoff) errors.cutoff = 'Enter a cutoff time.';
  else if (!isRealCutoff(cutoff)) {
    errors.cutoff = 'Use ISO 8601 with up to three fractional digits and a time zone, for example 2026-11-14T22:50:50.976Z or 2026-11-14T22:50:50+01:00.';
  }

  const skills = validateSkills(values.skill1, values.skill2);
  if (!skills.ok) Object.assign(errors, skills.errors);

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, request: { issueKey, cutoff, skills: [values.skill1, values.skill2] } };
}

export type SkillsValidation = { ok: true; skills: SkillPair } | { ok: false; errors: Pick<FieldErrors, 'skill1' | 'skill2'> };

/** Both skills non-empty and within the length cap, kept verbatim (spaces included). */
export function validateSkills(skill1: string, skill2: string, names: readonly [string, string] = ['skill 1', 'skill 2']): SkillsValidation {
  const errors: Pick<FieldErrors, 'skill1' | 'skill2'> = {};
  [skill1, skill2].forEach((skill, i) => {
    const field = i === 0 ? 'skill1' : 'skill2';
    const name = names[i === 0 ? 0 : 1];
    if (!skill.trim()) errors[field] = `Write the text of ${name}.`;
    else if (skill.length > MAX_SKILL_LENGTH) errors[field] = `${name.charAt(0).toUpperCase()}${name.slice(1)} is over ${MAX_SKILL_LENGTH.toLocaleString('en-US')} characters.`;
  });
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, skills: [skill1, skill2] };
}

const INPUT_KEYS = ['asOf', 'issueType', 'status', 'summary'] as const;
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Exactly the four masked fields, each a non-empty text, `asOf` a real instant. */
function isMaskedInput(value: unknown): value is MaskedInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return keys.length === INPUT_KEYS.length && INPUT_KEYS.every((key, i) => keys[i] === key && isText(record[key]))
    && !Number.isNaN(Date.parse(record.asOf as string));
}

/**
 * Accepts only `{ input: MaskedInput, decisions: [text, text] }`, both decisions non-empty.
 * Anything else is a contract violation, never a result: an unreadable reply must not pass for a decision.
 */
export function parseReplayResult(value: unknown): Parsed {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, message: 'The replay returned something other than an object.' };
  }
  const { input, decisions } = value as Record<string, unknown>;
  if (!isMaskedInput(input)) return { ok: false, message: 'The replay response must carry "input" as exactly asOf, summary, issueType and status.' };
  if (!Array.isArray(decisions) || decisions.length !== 2 || !decisions.every((d) => typeof d === 'string')) {
    return { ok: false, message: 'The replay response must carry "decisions" as exactly two text values.' };
  }
  if (!decisions.every(isText)) return { ok: false, message: 'The replay returned an empty decision.' };
  return { ok: true, result: { input, decisions: [decisions[0] as string, decisions[1] as string] } };
}

/** The resolver's coded refusals that need more than their own text to act on. */
export function explainFailure(message: string): string {
  if (/\bbilling_disabled\b/.test(message)) {
    return 'Billed runs are turned off on this installation (0 € mode): no ticket was read and no model was called. Use the recorded run above, or the local model in development.';
  }
  return message;
}

/** A readable message from whatever a rejected bridge call threw (Error, string, or a resolver's plain object). */
export function describeError(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'object' && error !== null) {
    const { message } = error as { message?: unknown };
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  return 'The replay failed without a message.';
}

export function formatInput(input: unknown): string {
  return typeof input === 'string' ? input : JSON.stringify(input, null, 2);
}
