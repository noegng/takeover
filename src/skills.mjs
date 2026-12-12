/**
 * Runs a user-written skill (an instruction) on one masked ticket with the Forge LLMs API.
 * `chat` is `chat` from `@forge/llm`, injected so tests never leave the process.
 */

// Active in the Forge LLMs model list when written (see README). `claude-*-5-5` models reject
// `temperature`/`top_p`, so no sampling parameter is ever sent.
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const MAX_COMPLETION_TOKENS = 1024;

// Provider-specific stop reasons meaning "cut off by the token limit" (the Forge docs do not list them).
const TRUNCATED = new Set(['length', 'max_tokens', 'max_completion_tokens']);

export class SkillError extends Error {
  /** @param {'llm_rate_limited'|'llm_failed'|'llm_invalid_response'|'llm_truncated'} code */
  constructor(code, message) {
    super(message);
    this.name = 'SkillError';
    this.code = code;
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content) && content.every((part) => part?.type === 'text' && typeof part.text === 'string')) {
    return content.map((part) => part.text).join('');
  }
  return null;
}

function decisionFrom(response) {
  const choice = response?.choices?.[0];
  if (!choice) throw new SkillError('llm_invalid_response', 'The model returned no answer.');
  if (TRUNCATED.has(choice.finish_reason)) throw new SkillError('llm_truncated', 'The model answer was cut off by the token limit.');
  const text = textOf(choice.message?.content)?.trim();
  if (!text) throw new SkillError('llm_invalid_response', 'The model returned an empty or unreadable answer.');
  return text;
}

/** @returns {Promise<string>} the model's decision for this skill, exactly as written by the model */
export async function runSkill({ chat, model, skill, input }) {
  const prompt = {
    model,
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    messages: [
      { role: 'system', content: skill },
      {
        role: 'user',
        content: `Ticket as known at ${input.asOf}:\n${JSON.stringify({ summary: input.summary, issueType: input.issueType, status: input.status }, null, 2)}\n\nGive your decision for this ticket.`,
      },
    ],
  };
  let response;
  try {
    response = await chat(prompt);
  } catch (error) {
    // Provider text can echo the prompt: report the HTTP status only.
    if (error?.status === 429) throw new SkillError('llm_rate_limited', 'The model service is rate limited. Try again in a minute.');
    throw new SkillError('llm_failed', `The model call failed${Number.isInteger(error?.status) ? ` (HTTP ${error.status})` : ''}.`);
  }
  return decisionFrom(response);
}

/** Both skills run concurrently (a resolver has 25 s). One failure rejects the whole run. */
export function runSkills({ chat, model = DEFAULT_MODEL, skills, input }) {
  return Promise.all(skills.map((skill) => runSkill({ chat, model, skill, input })));
}
