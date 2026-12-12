/**
 * Takeover project backend: read a Jira ticket's routing history and keep shared routing tests.
 *
 * Injected, so the module stays testable without the Forge runtime:
 * - `request(path)`: GET on a Jira REST path as the current user, resolving to `{ status, json() }`.
 * - `store`: `get(key)`, `set(key, value)` and `query({ prefix, cursor })` resolving to
 *   `{ results: [{ key, value }], nextCursor? }` (a thin wrapper over `@forge/kvs`).
 *
 * Every call re-checks the project against Jira and every ticket against the user's Jira access,
 * so a stored test is never shown for a ticket the user cannot open. Nothing is written to Jira
 * and no model is called.
 */
import { createHash } from 'node:crypto';

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,9}$/;
const ISSUE_NUMBER = /^[1-9]\d{0,9}$/;
const MAX_REASON = 1000;
const MAX_TEAM = 255;
const PAGE_SIZE = 100;
const MAX_CHANGELOG_PAGES = 50;
const MAX_STORE_PAGES = 50;
const ACCESS_CHECK_BATCH = 10;
const ISSUE_FIELDS = 'summary,updated,project';

class Refusal extends Error {}
const refuse = (message) => new Refusal(message);
const NOT_ACCESSIBLE = 'Ticket not found or not accessible.';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value) => typeof value === 'string';

async function getJson(request, path) {
  const response = await request(path);
  if (response?.status === 401 || response?.status === 403 || response?.status === 404) return null;
  if (!(response?.status >= 200 && response.status < 300)) throw refuse('Jira is unavailable, try again.');
  return response.json();
}

async function verifyProject(request, context) {
  const project = context?.extension?.project;
  if (!isString(project?.id) || !isString(project?.key) || !PROJECT_KEY.test(project.key)) throw refuse('Open Takeover from a Jira project.');
  const body = await getJson(request, `/rest/api/3/project/${project.key}`);
  if (!isObject(body) || String(body.id) !== project.id || body.key !== project.key) throw refuse('Project not found or not accessible.');
  return { id: project.id, key: project.key };
}

function issueKey(project, key) {
  if (!isString(key) || !key.startsWith(`${project.key}-`) || !ISSUE_NUMBER.test(key.slice(project.key.length + 1))) {
    throw refuse(`Enter a ticket key of project ${project.key}, like ${project.key}-12.`);
  }
  return key;
}

/** The ticket as the user sees it, or null when it is missing, hidden or in another project. */
async function readIssue(request, project, key) {
  const body = await getJson(request, `/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`);
  if (body === null) return null;
  const f = body?.fields;
  if (!isObject(f) || !isString(f.summary) || !isString(f.updated) || !isObject(f.project)) throw refuse('Jira sent an unexpected answer.');
  if (body.key !== key || String(f.project.id) !== project.id) return null;
  return { key, id: body.id, summary: f.summary, updated: f.updated };
}

async function readChangelog(request, key) {
  const histories = [];
  for (let startAt = 0, page = 0; ; page += 1) {
    if (page === MAX_CHANGELOG_PAGES) throw refuse('Ticket history is too long to read.');
    const body = await getJson(request, `/rest/api/3/issue/${key}/changelog?startAt=${startAt}&maxResults=${PAGE_SIZE}`);
    if (body === null) throw refuse(NOT_ACCESSIBLE);
    if (!Array.isArray(body?.values) || !Number.isInteger(body.total) || body.startAt !== startAt) throw refuse('Jira sent an unexpected answer.');
    for (const entry of body.values) {
      if (!isString(entry?.created) || !Array.isArray(entry.items)) throw refuse('Jira sent an unexpected answer.');
      histories.push({ created: entry.created, items: entry.items.filter(isObject) });
    }
    startAt += body.values.length;
    if (startAt >= body.total) return histories;
    if (body.values.length === 0 || body.isLast === true) throw refuse('Jira returned an incomplete ticket history.');
  }
}

const isField = (item, id, name) => item.fieldId === id || (item.fieldtype === 'jira' && item.field === name);
const isComponent = (item) => isField(item, 'components', 'Component');
const isSummary = (item) => isField(item, 'summary', 'summary');

/**
 * Last component attribution (an item that adds a component) and the title known just before it:
 * summary changes from that entry onwards are undone, newest first. No attribution: dates are null.
 */
function lastAttribution(summary, histories) {
  const index = histories.findLastIndex((h) => h.items.some((item) => isComponent(item) && isString(item.toString)));
  if (index === -1) return { title: summary, at: null, from: null, to: null };
  let title = summary;
  for (let i = histories.length - 1; i >= index; i -= 1) {
    for (const item of histories[i].items.toReversed()) {
      if (isSummary(item) && isString(item.fromString)) title = item.fromString;
    }
  }
  const items = histories[index].items.filter(isComponent);
  const added = items.findLast((item) => isString(item.toString));
  const removed = isString(added.fromString) ? added : items.find((item) => isString(item.fromString) && !isString(item.toString));
  return { title, at: histories[index].created, from: removed?.fromString ?? null, to: added.toString };
}

async function projectTeams(request, project) {
  const body = await getJson(request, `/rest/api/3/project/${project.key}/components`);
  if (!Array.isArray(body)) throw refuse('Project components are not accessible.');
  return body.filter((c) => isString(c?.name)).map((c) => c.name);
}

const storeKey = (project, key) => `test:${project.id}:${key}`;
const isTest = (value, key) =>
  isObject(value) && value.key === key && isString(value.team) && isString(value.reason) && isString(value.at);
const asTest = ({ key, team, reason, at }) => ({ key, team, reason, at });

/** Changes when the ticket is edited in Jira or its shared test changes. */
function revisionOf(issue, test) {
  const state = JSON.stringify([issue.key, issue.updated, test ?? null]);
  return createHash('sha256').update(state).digest('hex').slice(0, 32);
}

async function storedTest(store, project, key) {
  const value = await store.get(storeKey(project, key));
  return isTest(value, key) ? asTest(value) : null;
}

async function inspect(deps, project, key, cloudId) {
  const issue = await readIssue(deps.request, project, key);
  if (issue === null) throw refuse(NOT_ACCESSIBLE);
  const [histories, teams, test] = await Promise.all([
    readChangelog(deps.request, key),
    projectTeams(deps.request, project),
    storedTest(deps.store, project, key),
  ]);
  const ticket = { key, ...lastAttribution(issue.summary, histories), teams, revision: revisionOf(issue, test) };
  const result = { ok: true, ticket, tests: test ? [test] : [] };
  // Only inspection needs today's links. No graph fields enter shared tests or historical inputs.
  if (deps.graph && cloudId) result.graph = await deps.graph({cloudId, issueId: issue.id});
  return result;
}

function boundedText(value, max, label) {
  const text = isString(value) ? value.trim() : '';
  if (text === '' || text.length > max) throw refuse(`${label} is required (at most ${max} characters).`);
  return text;
}

async function save(deps, project, key, payload) {
  const team = boundedText(payload.team, MAX_TEAM, 'Team');
  const reason = boundedText(payload.reason, MAX_REASON, 'Reason');
  if (!isString(payload.revision)) throw refuse('Reload the ticket before saving.');
  const current = await inspect(deps, project, key);
  if (!current.ticket.teams.includes(team)) throw refuse('Choose a component of this project.');
  if (current.ticket.revision !== payload.revision) throw refuse('This ticket or its test changed. Reload it before saving.');
  const test = { key, team, reason, at: deps.now().toISOString() };
  await deps.store.set(storeKey(project, key), test);
  return inspect(deps, project, key);
}

async function list(deps, project) {
  const prefix = `test:${project.id}:`;
  const candidates = [];
  let cursor;
  for (let page = 0; ; page += 1) {
    if (page === MAX_STORE_PAGES) throw refuse('Too many tests to list.');
    const { results = [], nextCursor } = (await deps.store.query({ prefix, cursor })) ?? {};
    for (const { key, value } of results) {
      const ticketKey = key.slice(prefix.length);
      if (isTest(value, ticketKey) && ticketKey.startsWith(`${project.key}-`)) candidates.push(asTest(value));
    }
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  const visible = [];
  for (let i = 0; i < candidates.length; i += ACCESS_CHECK_BATCH) {
    const batch = candidates.slice(i, i + ACCESS_CHECK_BATCH);
    const issues = await Promise.all(batch.map((test) => readIssue(deps.request, project, test.key)));
    visible.push(...batch.filter((_, j) => issues[j] !== null));
  }
  visible.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
  return { ok: true, tests: visible };
}

async function check(deps, project, key, payload) {
  if (!isString(payload.team) || payload.team.trim() === '') throw refuse('Team is required.');
  if ((await readIssue(deps.request, project, key)) === null) throw refuse(NOT_ACCESSIBLE);
  const test = await storedTest(deps.store, project, key);
  if (test === null) return { ok: true, verdict: 'untested', tests: [] };
  return { ok: true, verdict: test.team === payload.team.trim() ? 'pass' : 'blocked', tests: [test] };
}

async function run(deps, payload, context) {
  if (!isObject(payload) || !['inspect', 'save', 'list', 'check'].includes(payload.op)) throw refuse('Unknown request.');
  const project = await verifyProject(deps.request, context);
  if (payload.op === 'list') return list(deps, project);
  const key = issueKey(project, payload.key);
  if (payload.op === 'inspect') return inspect(deps, project, key, context.cloudId);
  if (payload.op === 'save') return save(deps, project, key, payload);
  return check(deps, project, key, payload);
}

/**
 * @param {{ request: (path: string) => Promise<{status: number, json(): Promise<unknown>}>,
 *   store: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void>,
 *     query(q: {prefix: string, cursor?: string}): Promise<{results: {key: string, value: unknown}[], nextCursor?: string}> },
 *   now?: () => Date }} deps
 */
export function createProject({ request, store, graph, now = () => new Date() }) {
  const deps = { request, store, graph, now };
  return async ({ payload, context } = {}) => {
    try {
      return await run(deps, payload, context);
    } catch (error) {
      // Only our own messages reach the UI; Jira bodies, store and network errors never do.
      return { ok: false, error: error instanceof Refusal ? error.message : 'Something went wrong, try again.' };
    }
  };
}
