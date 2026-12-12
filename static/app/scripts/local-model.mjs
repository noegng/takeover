// Free, local new run for the demo: the two skills on one recorded routing case, answered by llama-server on this machine.
// Never reaches a paid model: the only URL is the loopback one below. Used by the Vite dev server only (vite.config.ts).
import { readFileSync } from 'node:fs';
import { runSkill } from '../../../src/skills.mjs';

export const LOCAL_MODEL_URL = 'http://127.0.0.1:18520/v1/chat/completions';
export const LOCAL_MODEL_START = 'llama-server -m <your path>/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf --host 127.0.0.1 --port 18520 -c 4096 (weights not bundled, see static/app/README.md)';
const MAX_SKILL_LENGTH = 10_000;

const { cases } = JSON.parse(readFileSync(new URL('../src/routing-run.json', import.meta.url), 'utf8'));
const fail = (code, text) => { throw new Error(`${code}: ${text}`); };

/** Same settings as spikes/routing/run.mjs, so a new run can be compared with the recorded one. */
function localChat(fetchImpl, failures) {
  return async ({ messages }) => {
    try {
      return await callLocalModel(fetchImpl, messages);
    } catch (error) {
      failures.push(error); // runSkill rewrites transport errors; keep ours to show how to start the model
      throw error;
    }
  };
}

export async function callLocalModel(fetchImpl, messages, signal) {
  let response;
  try {
    response = await fetchImpl(LOCAL_MODEL_URL, {
      method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, temperature: 0, seed: 42, max_tokens: 16, stream: false }),
    });
  } catch {
    fail('local_model_unavailable', `No local model answers on 127.0.0.1:18520. Start it with: ${LOCAL_MODEL_START}`);
  }
  if (!response.ok) fail('local_model_unavailable', `The local model answered HTTP ${response.status}.`);
  return response.json();
}

/** @returns {Promise<{ input: object, decisions: [string, string] }>} */
export async function runLocalReplay({ issueKey, skills, fetchImpl = fetch }) {
  const routed = cases.find((c) => c.issueKey === issueKey);
  if (!routed) fail('not_a_sample', 'Local runs only replay the recorded routing cases; other tickets need Jira.');
  if (!Array.isArray(skills) || skills.length !== 2 || !skills.every((s) => typeof s === 'string' && s.trim() && s.length <= MAX_SKILL_LENGTH)) {
    fail('invalid_input', `Give exactly two non-empty skills of ${MAX_SKILL_LENGTH} characters at most.`);
  }
  // Already replayed in strict mode and masked when recorded (spikes/routing/cases.mjs, mask.mjs).
  const input = routed.input;
  const failures = [];
  const chat = localChat(fetchImpl, failures);
  const decisions = [];
  // One after the other, as in the recorded run.
  for (const skill of skills) {
    try {
      decisions.push(await runSkill({ chat, skill, input }));
    } catch (error) {
      throw failures[0] ?? error;
    }
  }
  return { input, decisions };
}
