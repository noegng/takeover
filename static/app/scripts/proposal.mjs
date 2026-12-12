// Free, local proposal loop for the dev server (proposal-plugin.ts): the 7 B model on 127.0.0.1 suggests one line
// from the reviewer's corrections, then replays a skill on the 49 recorded routing cases. Never reaches a paid model.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runSkill } from '../../../src/skills.mjs';
import { LOCAL_MODEL_URL, LOCAL_MODEL_START } from './local-model.mjs';

const MAX_SKILL_LENGTH = 10_000;
const MAX_REASON_LENGTH = 500;
const MAX_BODY = 50_000;
const { cases, labels } = JSON.parse(readFileSync(new URL('../src/routing-run.json', import.meta.url), 'utf8'));
const ANSWER_LINE = `Answer with one label only: ${labels.slice(0, -1).join(', ')}, or ${labels.at(-1)}.`;
const fail = (code, text) => { throw new Error(`${code}: ${text}`); };
const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;

/** One loopback call. The stop signal reaches fetch, so llama-server sees the connection close. */
async function callModel(fetchImpl, body, signal) {
  let response;
  try {
    response = await fetchImpl(LOCAL_MODEL_URL, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, temperature: 0, seed: 42, stream: false }), signal,
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    fail('local_model_unavailable', `No local model answers on 127.0.0.1:18520. Start it with: ${LOCAL_MODEL_START}`);
  }
  if (!response.ok) fail('local_model_unavailable', `The local model answered HTTP ${response.status}.`);
  return response.json();
}

function checkCorrections(corrections) {
  if (!Array.isArray(corrections) || corrections.length === 0) fail('invalid_input', 'Correct at least one ticket before asking for a suggestion.');
  return corrections.map((c) => {
    const routed = cases.find((r) => r.issueKey === c?.issueKey);
    if (!routed) fail('invalid_input', 'Corrections must name recorded routing cases.');
    if (!labels.includes(c.team)) fail('invalid_input', `A correction must name one of: ${labels.join(', ')}.`);
    if (c.current !== undefined && !labels.includes(c.current)) fail('invalid_input', 'The current answer must be a team label.');
    if (typeof c.reason !== 'string' || c.reason.length > MAX_REASON_LENGTH) fail('invalid_input', `A reason has ${MAX_REASON_LENGTH} characters at most.`);
    return { input: routed.input, team: c.team, current: c.current, reason: c.reason.trim() };
  });
}

/** Only the corrected tickets reach the model, masked and without their key: the 49-case control set stays unseen. */
function suggestPrompt(skill, corrections) {
  const shown = corrections.map(({ input, team, current, reason }) => [
    `- ${input.issueType} ticket, status ${input.status}: "${input.summary}"`,
    current ? `  The agent sent it to ${current}. The reviewer routed it to ${team}.` : `  The reviewer routed it to ${team}.`,
    reason ? `  Reviewer's reason: ${reason}` : '',
  ].filter(Boolean).join('\n'));
  // Fenced, and "you do not route tickets": otherwise the 7 B obeys the skill's own "Answer with one label only"
  // and answers a label (first real trial, 11 Dec 2026).
  return [
    { role: 'system', content: `You are editing the text of a routing instruction for an AI agent that sends Apache Kafka Jira tickets to one team: ${labels.join(', ')}. You do not route tickets yourself. A reviewer corrected the agent on some tickets. Write ONE new rule sentence for the instruction, starting with "If the ticket", so that tickets like the corrected ones go to the reviewer's team without changing how other tickets are routed. Generalise from the reviewer's reasons; do not quote a ticket title. Reply with that sentence only.` },
    { role: 'user', content: `<instruction>\n${skill}\n</instruction>\n\n<corrections>\n${shown.join('\n')}\n</corrections>\n\nNew rule sentence (starts with "If the ticket"):` },
  ];
}

/** "Sentence to add: "If …"" → "If …." Returns null when nothing usable is left. */
function cleanLine(text) {
  const first = text.split('\n').map((l) => l.trim()).find(Boolean);
  if (!first) return null;
  const line = first.replace(/^(new rule sentence|sentence to add|sentence|rule)[^:]{0,30}:\s*/i, '').replace(/^["'`*]+|["'`*]+$/g, '').trim();
  if (line.length < 10 || line.length > 400) return null;
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

/** @returns {Promise<{ skill: string }>} the active skill with one added line, label instruction kept last */
export async function suggestSkill({ skill, corrections, fetchImpl = fetch, signal }) {
  if (!isText(skill, MAX_SKILL_LENGTH)) fail('invalid_input', `The active skill must be non-empty, ${MAX_SKILL_LENGTH} characters at most.`);
  const shown = checkCorrections(corrections);
  const response = await callModel(fetchImpl, { messages: suggestPrompt(skill, shown), max_tokens: 120 }, signal);
  const choice = response?.choices?.[0];
  if (choice?.finish_reason === 'length') fail('invalid_suggestion', 'The local model was cut off before finishing its sentence.');
  const content = choice?.message?.content;
  const line = typeof content === 'string' ? cleanLine(content) : null;
  if (!line) fail('invalid_suggestion', 'The local model returned no usable sentence.');
  if (/\b[A-Z][A-Z0-9]+-\d+\b/.test(line) || /answer with/i.test(line)) fail('invalid_suggestion', `The local model wrote a sentence that cannot be added: "${line}"`);
  const base = skill.trim().replace(/\s*Answer with one label only:[^\n]*$/, '');
  if (base.includes(line)) fail('invalid_suggestion', 'The local model repeated a sentence already in the skill.');
  return { skill: `${base} ${line} ${ANSWER_LINE}` };
}

// Same reading as spikes/routing/run.mjs.
const readLabel = (text) => labels.find((l) => text.trim().replace(/[.!"'`]+/g, '').toLowerCase() === l.toLowerCase()) ?? null;

// A tab receives a handle, never partial predictions. Only this process can supply prior answers.
// A new run, an expired handle or a different instruction starts from the first case.
const checkpoints = new Map();
const ttl = 30 * 60 * 1000;
function startRun(skill, resume) {
  const digest = createHash('sha256').update(skill).digest('hex');
  const saved = checkpoints.get(resume);
  if (saved?.digest === digest && saved.expires > Date.now()) {
    return { digest, answers: { ...saved.answers }, token: resume };
  }
  return { digest, answers: {}, token: randomUUID() };
}

function checkpoint(run) {
  checkpoints.delete(run.token);
  if (checkpoints.size >= 16) checkpoints.delete(checkpoints.keys().next().value);
  checkpoints.set(run.token, { digest: run.digest, answers: run.answers, expires: Date.now() + ttl });
}

/** @returns {Promise<{ answers: Record<string, string> }>} every recorded case answered with a label, or a throw */
export async function replaySkill({ skill, fetchImpl = fetch, signal, onProgress = () => {}, resume }) {
  if (!isText(skill, MAX_SKILL_LENGTH)) fail('invalid_input', `The skill must be non-empty, ${MAX_SKILL_LENGTH} characters at most.`);
  const failures = [];
  // Same settings as the recorded run, so the new candidate is comparable with versions A and B.
  const chat = async ({ messages }) => {
    try {
      return await callModel(fetchImpl, { messages, max_tokens: 16 }, signal);
    } catch (error) {
      failures.push(error); // runSkill rewrites errors; keep ours (stop, model absent)
      throw error;
    }
  };
  const run = startRun(skill, resume);
  const { answers } = run;
  for (const [index, routed] of cases.entries()) {
    if (Object.hasOwn(answers, routed.issueKey)) continue;
    signal?.throwIfAborted();
    let text;
    try {
      text = await runSkill({ chat, skill, input: routed.input });
    } catch (error) {
      throw failures[0] ?? error;
    }
    const label = readLabel(text);
    if (!label) fail('unreadable_answer', `${routed.issueKey} answered "${text.slice(0, 80)}", not one of ${labels.join(', ')}.`);
    answers[routed.issueKey] = label;
    checkpoint(run);
    onProgress(index + 1, run.token);
  }
  checkpoints.delete(run.token);
  return { answers };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Middleware mounted at /__proposal: POST /suggest → { skill }; POST /replay → NDJSON lines { done, checkpoint } then { answers }.
 * Errors are { error: "code: text" }. Closing the request stops the model calls.
 */
export async function handleProposal(req, res, { fetchImpl = fetch } = {}) {
  const send = (status, body) => {
    if (res.headersSent) return void res.end(`${JSON.stringify(body)}\n`);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  // Loopback peer and loopback Host header (DNS rebinding); a JSON content type forces a CORS preflight never answered.
  if (!LOOPBACK.has(req.socket.remoteAddress) || !LOCAL_HOST.test(req.headers.host ?? '')) return send(403, { error: 'forbidden: Local route.' });
  const path = (req.url ?? '').split('?')[0];
  if (path !== '/suggest' && path !== '/replay') return send(404, { error: 'not_found: Unknown proposal route.' });
  if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return send(405, { error: 'invalid_input: POST JSON only.' });
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) return send(413, { error: 'invalid_input: Request too large.' });
  }
  const stop = new AbortController();
  res.on('close', () => { if (!res.writableFinished) stop.abort(); });
  try {
    const body = JSON.parse(raw);
    if (path === '/suggest') return send(200, await suggestSkill({ skill: body?.skill, corrections: body?.corrections, fetchImpl, signal: stop.signal }));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/x-ndjson');
    const result = await replaySkill({
      skill: body?.skill, resume: body?.resume, fetchImpl, signal: stop.signal,
      onProgress: (done, checkpoint) => res.write(`${JSON.stringify({ done, checkpoint })}\n`),
    });
    send(200, result);
  } catch (error) {
    if (stop.signal.aborted) return void res.destroy();
    const message = error instanceof SyntaxError ? 'invalid_input: Malformed JSON.'
      : error instanceof Error ? error.message : 'internal_error: Proposal failed.';
    send(400, { error: message });
  }
}
