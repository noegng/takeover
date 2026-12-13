/**
 * Takeover project backend: read a Jira ticket's routing history and keep shared routing tests.
 *
 * Injected, so the module stays testable without the Forge runtime:
 * - `request(path)`: GET on a Jira REST path as the current user, resolving to `{ status, json() }`.
 * - `store`: `get(key)`, `query({ prefix, cursor })` resolving to `{ results: [{ key, value }], nextCursor? }`,
 *   `version(projectId)` and `commit(sets, deletes, { project, version })` (`createKvsStore` over `@forge/kvs`).
 *   Every save, retireTest, decide and pauseRule reads the version first and commits only at that version.
 *
 * Every call re-checks the project against Jira and every ticket against the user's Jira access,
 * so a stored test is never shown for a ticket the user cannot open. Nothing is written to Jira
 * and no model is called.
 *
 * Governance: anyone who can browse the project reads, measures and creates a test on a ticket without one.
 * Deciding, pausing, retiring a test and replacing a test need ADMINISTER_PROJECTS, asked of Jira as the caller
 * on every call (any unclear answer is a no). Every write is attributed to a per-project pseudonym of the
 * `context.accountId` Forge supplies, keyed by a per-project secret (`pseudonymKey`, Forge secret storage in production);
 * the payload never names the author and no raw account id is stored.
 */

import { conflictingKeys, corrections, currentRules, matchingRules, recurringPatterns, routeTitle, ruleTerm, simulate } from './routing-loop.mjs';
import { saferAlternative, supportOf } from './rule-alternative.mjs';
import { guardInProcess, StoreConflict } from './kvs-store.mjs';

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,9}$/;
const ISSUE_NUMBER = /^[1-9]\d{0,9}$/;
const MAX_REASON = 1000;
const MAX_TEAM = 255;
const PAGE_SIZE = 100;
const MAX_CHANGELOG_PAGES = 50;
const MAX_STORE_PAGES = 50;
const ACCESS_CHECK_BATCH = 10;
const ISSUE_FIELDS = 'summary,updated,project';
const DECISION_FIELDS = 'summary,updated,created,project,components';
const SCAN_LIMIT = 50;
const MAX_TESTS_OUTSIDE_SCAN = 20;
const MAX_HISTORY = 20;
const MAX_TITLE = 255;
const RULE_ID = /^[0-9a-f]{32}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const NUMERIC_ID = /^\d{1,18}$/;
const MAX_AUDIT = 20;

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

/** True only when Jira, asked as the caller, plainly grants ADMINISTER_PROJECTS on this project. */
async function isProjectAdmin(request, project) {
  if (!NUMERIC_ID.test(project.id)) return false;
  try {
    const response = await request(`/rest/api/3/mypermissions?projectId=${project.id}&permissions=ADMINISTER_PROJECTS`);
    if (!(response?.status >= 200 && response.status < 300)) return false;
    const body = await response.json();
    return body?.permissions?.ADMINISTER_PROJECTS?.havePermission === true;
  } catch {
    return false;
  }
}

const accountOf = (context) => (isString(context?.accountId) && ACCOUNT_ID.test(context.accountId) ? context.accountId : null);

/**
 * The author of a write: a display name stable for one person within one project, derived from the Forge context only
 * and keyed by the project's secret. Without the key, anyone who knows an account id (Jira shows them to every member)
 * could recompute the name.
 */
async function authorOf(deps, project, accountId) {
  const key = await deps.pseudonymKey(project.id);
  if (!isString(key) || key === '') throw refuse('Something went wrong, try again.');
  return `Member ${(await revision(['actor', project.id, key, accountId])).slice(0, 6)}`;
}

/** Manage rights for this call: a known account and a project admin. */
async function canManage(deps, project, accountId) {
  return accountId !== null && await isProjectAdmin(deps.request, project);
}

async function requireAdmin(deps, project, accountId, what) {
  if (!await canManage(deps, project, accountId)) throw refuse(`Only a project administrator can ${what}.`);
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
  const title = titleBefore(summary, histories, index);
  const items = histories[index].items.filter(isComponent);
  const added = items.findLast((item) => isString(item.toString));
  const removed = isString(added.fromString) ? added : items.find((item) => isString(item.fromString) && !isString(item.toString));
  return { title, at: histories[index].created, from: removed?.fromString ?? null, to: added.toString };
}

/** The title Jira showed just before entry `from`: summary changes from that entry onwards undone, newest first. */
function titleBefore(summary, histories, from) {
  let title = summary;
  const items = histories.slice(from).flatMap((h) => h.items);
  for (const item of items.toReversed()) {
    if (isSummary(item) && isString(item.fromString)) title = item.fromString;
  }
  return title;
}

async function projectTeams(request, project) {
  const body = await getJson(request, `/rest/api/3/project/${project.key}/components`);
  if (!Array.isArray(body)) throw refuse('Project components are not accessible.');
  return body.filter((c) => isString(c?.name)).map((c) => c.name);
}

const storeKey = (project, key) => `test:${project.id}:${key}`;
const isTest = (value, key) =>
  isObject(value) && value.key === key && isString(value.team) && isString(value.reason) && isString(value.at);
const asTest = ({ key, team, reason, at, actor }) => ({ key, team, reason, at, ...(isString(actor) ? { actor } : {}) });

/** Changes when the ticket is edited in Jira or its shared test changes. */
function revisionOf(issue, test) {
  return revision([issue.key, issue.updated, test ?? null]);
}

async function revision(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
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
  const ticket = { key, ...lastAttribution(issue.summary, histories), teams, revision: await revisionOf(issue, test) };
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

async function inspectView(deps, project, key, cloudId, accountId) {
  const [view, manage] = await Promise.all([inspect(deps, project, key, cloudId), canManage(deps, project, accountId)]);
  return { ...view, canManage: manage };
}

async function save(deps, project, key, payload, accountId, commit) {
  const team = boundedText(payload.team, MAX_TEAM, 'Team');
  const reason = boundedText(payload.reason, MAX_REASON, 'Reason');
  if (!isString(payload.revision)) throw refuse('Reload the ticket before saving.');
  const current = await inspect(deps, project, key);
  if (!current.ticket.teams.includes(team)) throw refuse('Choose a component of this project.');
  if (current.ticket.revision !== payload.revision) throw refuse('This ticket or its test changed. Reload it before saving.');
  if (current.tests.length && !await canManage(deps, project, accountId)) {
    throw refuse('A shared test already protects this ticket. Only a project administrator can replace it.');
  }
  const at = deps.now().toISOString();
  const actor = await authorOf(deps, project, accountId);
  const test = { key, team, reason, at, actor };
  await commit([[storeKey(project, key), test], audit(project, { action: 'save', actor, at, detail: TEST_HIDDEN.save }, { key, team })]);
  return inspectView(deps, project, key, undefined, accountId);
}

/** Removes the test of a ticket the admin can open, at the revision they inspected. Tickets nobody can open stay. */
async function retireTest(deps, project, key, payload, accountId, commit) {
  await requireAdmin(deps, project, accountId, 'retire a shared test');
  const reason = boundedText(payload.reason, MAX_REASON, 'Reason');
  if (!isString(payload.revision)) throw refuse('Reload the ticket before retiring its test.');
  const current = await inspect(deps, project, key);
  const [test] = current.tests;
  if (!test) throw refuse('This ticket has no shared test to retire.');
  if (current.ticket.revision !== payload.revision) throw refuse('This ticket or its test changed. Reload it before retiring the test.');
  // The ticket, component and motif stay server-side: the audit shows the component only to readers of the ticket.
  const actor = await authorOf(deps, project, accountId);
  const entry = audit(project, { action: 'retire', actor, at: deps.now().toISOString(), detail: TEST_HIDDEN.retire }, { key, team: test.team, reason });
  await commit([entry], [storeKey(project, key)]);
  return { ok: true };
}

/** Shared tests of this project, split by whether the current user can open their ticket. */
async function sharedTests(deps, project, { strict = false } = {}) {
  const prefix = `test:${project.id}:`;
  const candidates = [];
  let cursor;
  for (let page = 0; ; page += 1) {
    if (page === MAX_STORE_PAGES) throw refuse('Too many tests to list.');
    const pageData = await deps.store.query({ prefix, cursor });
    if (strict && !Array.isArray(pageData?.results)) throw refuse(EXPORT_INCOMPLETE);
    const { results = [], nextCursor } = pageData ?? {};
    for (const { key, value } of results) {
      const ticketKey = key.slice(prefix.length);
      if (!key.startsWith(prefix) || !isTest(value, ticketKey) || !ticketKey.startsWith(`${project.key}-`)) {
        if (strict) throw refuse(EXPORT_INCOMPLETE);
        continue;
      }
      if (strict && !ISSUE_NUMBER.test(ticketKey.slice(project.key.length + 1))) throw refuse(EXPORT_INCOMPLETE);
      candidates.push(asTest(value));
    }
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  const issues = await inBatches(candidates, (test) => readIssue(deps.request, project, test.key));
  const visible = candidates.filter((_, i) => issues[i] !== null);
  visible.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
  return { visible, hidden: candidates.length - visible.length };
}

const EXPORT_INCOMPLETE = 'Cannot export all shared tests. Check ticket access and project components.';

async function exportTests(deps, project, accountId) {
  await requireAdmin(deps, project, accountId, 'export shared tests');
  const { visible, hidden } = await sharedTests(deps, project, { strict: true });
  if (hidden) throw refuse(EXPORT_INCOMPLETE);
  if (!visible.length) throw refuse('There are no shared tests to export.');
  const teams = new Set(await projectTeams(deps.request, project));
  const tests = visible.map(({ key, team }) => {
    if (!teams.has(team) || !team || team !== team.trim() || /[\x00-\x1f]|[.!]$/.test(team)) throw refuse(EXPORT_INCOMPLETE);
    return { key, expected: team };
  }).sort((a, b) => a.key.localeCompare(b.key));
  if (tests.some((t, i) => t.key === tests[i - 1]?.key)) throw refuse(EXPORT_INCOMPLETE);
  return { ok: true, data: { schema: 'takeover-tests/v1', project: project.key, tests } };
}

async function list(deps, project, accountId) {
  const [{ visible }, manage] = await Promise.all([sharedTests(deps, project), canManage(deps, project, accountId)]);
  return { ok: true, tests: visible, canManage: manage };
}

/** Where a title goes for this project: the issue's test, else the active rules (see `routeTitle`). */
async function route(deps, project, title, test) {
  const rules = await activeRules(deps, project);
  // Today's components: a rule whose target was removed must not route anything.
  const matches = matchingRules(title, rules);
  const teams = !test && matches.length ? await projectTeams(deps.request, project) : [];
  return routeTitle({ test, matches, teams });
}

async function check(deps, project, key, payload) {
  if (!isString(payload.team) || payload.team.trim() === '') throw refuse('Team is required.');
  const team = payload.team.trim();
  const issue = await readIssue(deps.request, project, key);
  if (issue === null) throw refuse(NOT_ACCESSIBLE);
  const test = await storedTest(deps.store, project, key);
  if (test !== null) return { ok: true, verdict: test.team === team ? 'pass' : 'blocked', tests: [test] };
  const { source, team: routed, matches } = await route(deps, project, issue.summary, null);
  if (source === 'none') return { ok: true, verdict: 'untested', tests: [] };
  const verdict = source === 'rule' ? (routed === team ? 'pass' : 'blocked') : 'untested';
  return { ok: true, verdict, tests: [], source, team: routed, matches };
}

/** Exactly one of an issue key (its current summary, read as the user) or a hypothetical title, never stored. */
async function suggest(deps, project, payload) {
  const hasKey = payload.key !== undefined;
  if (hasKey === (payload.title !== undefined)) throw refuse('Give either a ticket key or a title.');
  if (!hasKey) return { ok: true, ...await route(deps, project, boundedText(payload.title, MAX_TITLE, 'Title'), null) };
  const key = issueKey(project, payload.key);
  const issue = await readIssue(deps.request, project, key);
  if (issue === null) throw refuse(NOT_ACCESSIBLE);
  return { ok: true, ...await route(deps, project, issue.summary, await storedTest(deps.store, project, key)) };
}

// ---- supervision loop: decisions recorded in Jira, corrections, pattern, measured rule, human decision ----

/** A searched or read issue of this project, or null when it belongs elsewhere. Components are names. */
function decisionIssue(body, project) {
  const f = body?.fields;
  if (!isObject(f) || !isString(body.key) || !isString(f.summary) || !isString(f.updated) || !isString(f.created) || !isObject(f.project)) {
    throw refuse('Jira sent an unexpected answer.');
  }
  if (String(f.project.id) !== project.id || !body.key.startsWith(`${project.key}-`)) return null;
  const components = Array.isArray(f.components) ? f.components.filter((c) => isString(c?.name)).map((c) => c.name) : [];
  return { key: body.key, summary: f.summary, updated: f.updated, created: f.created, components };
}

/**
 * The routing decision a person recorded in Jira: the component the ticket holds now, set by the last component
 * change in the changelog (an addition or a removal), else at creation. Several components: no single decision.
 */
function decisionOf(issue, histories, tested) {
  const index = histories.findLastIndex((h) => h.items.some(isComponent));
  const changed = index !== -1;
  const title = titleBefore(issue.summary, histories, changed ? index : 0);
  if (issue.components.length === 1) {
    const at = changed ? histories[index].created : issue.created;
    return { key: issue.key, title, at, jira: issue.components[0], source: changed ? 'change' : 'creation' };
  }
  // A shared test still needs its title to be measured; Jira holds no single decision for it.
  if (tested) return { key: issue.key, title, at: null, jira: null, source: 'none' };
  return null;
}

async function inBatches(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += ACCESS_CHECK_BATCH) out.push(...await Promise.all(items.slice(i, i + ACCESS_CHECK_BATCH).map(fn)));
  return out;
}

/**
 * Everything the loop measures, read as the current user: the most recently updated tickets with a component,
 * plus the tickets of visible shared tests outside that window (bounded). No field after the decision is used.
 */
async function collect(deps, project) {
  const jql = `project = "${project.key}" AND component is not EMPTY ORDER BY updated DESC`;
  const body = await getJson(deps.request, `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=${DECISION_FIELDS}&maxResults=${SCAN_LIMIT}`);
  if (body === null) throw refuse('Project tickets are not accessible.');
  if (!Array.isArray(body?.issues)) throw refuse('Jira sent an unexpected answer.');
  const scanned = body.issues.map((b) => decisionIssue(b, project)).filter((i) => i !== null);
  const truncated = body.isLast === false || isString(body.nextPageToken);
  const { visible: tests, hidden } = await sharedTests(deps, project);
  const testKeys = new Set(tests.map((t) => t.key));
  const scannedKeys = new Set(scanned.map((i) => i.key));
  const outside = tests.filter((t) => !scannedKeys.has(t.key)).slice(0, MAX_TESTS_OUTSIDE_SCAN);
  const extra = (await inBatches(outside, async (t) => {
    const raw = await getJson(deps.request, `/rest/api/3/issue/${t.key}?fields=${DECISION_FIELDS}`);
    return raw === null ? null : decisionIssue(raw, project);
  })).filter((i) => i !== null);
  const issues = [...scanned, ...extra];
  const histories = await inBatches(issues, (i) => readChangelog(deps.request, i.key));
  const decisions = [];
  const revisions = {};
  let excluded = 0;
  for (const [i, issue] of issues.entries()) {
    const decision = decisionOf(issue, histories[i], testKeys.has(issue.key));
    if (decision === null) { excluded += 1; continue; }
    decisions.push(decision);
    revisions[issue.key] = await revisionOf(issue, tests.find((t) => t.key === issue.key));
  }
  return { decisions, tests, hidden, revisions, scanned: scanned.length, truncated, excluded };
}

const historyPrefix = (project) => `decision:${project.id}:`;
const isRuleDecision = (v) => isObject(v) && (v.choice === 'approve' || v.choice === 'reject') && isObject(v.rule)
  && isString(v.rule.term) && isString(v.rule.team) && isString(v.text) && isString(v.reason) && isString(v.at) && isObject(v.counts);

async function ruleHistory(deps, project) {
  const decisions = [];
  let cursor;
  for (let page = 0; page < MAX_STORE_PAGES; page += 1) {
    const { results = [], nextCursor } = (await deps.store.query({ prefix: historyPrefix(project), cursor })) ?? {};
    for (const { value } of results) if (isRuleDecision(value)) decisions.push(value);
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return decisions.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_HISTORY)
    .map(({ choice, rule, text, reason, at, counts, measured, actor }) => ({
      choice, rule: { term: rule.term, team: rule.team }, text, reason, at, counts, measured, ...(isString(actor) ? { actor } : {}),
    }));
}

// ---- audit: one record per governed change, `audit:<project id>:<at>:<nonce>`; only safe fields are shown ----

const auditPrefix = (project) => `audit:${project.id}:`;
const AUDIT_ACTIONS = ['approve', 'reject', 'pause', 'retire', 'save'];
const isAudit = (v) => isObject(v) && AUDIT_ACTIONS.includes(v.action) && isString(v.actor) && isString(v.at) && isString(v.detail);

/** A `[key, value]` write; `secret` fields are kept for the record and never listed. */
function audit(project, { action, actor, at, detail }, secret = {}) {
  return [`${auditPrefix(project)}${at}:${crypto.randomUUID().slice(0, 8)}`, { ...secret, action, actor, at, detail }];
}

// A test's component is shown only to someone who can open its ticket now; otherwise, and for entries written
// before the ticket was recorded, a neutral line. The stored detail is always neutral.
const TEST_HIDDEN = { save: 'Test saved', retire: 'Test retired' };
const TEST_SHOWN = { save: (team) => `Test → ${team}`, retire: (team) => `Test retired (was ${team})` };
const isTestAction = (action) => action === 'save' || action === 'retire';

async function auditTrail(deps, project) {
  const entries = [];
  let cursor;
  for (let page = 0; page < MAX_STORE_PAGES; page += 1) {
    const { results = [], nextCursor } = (await deps.store.query({ prefix: auditPrefix(project), cursor })) ?? {};
    for (const { value } of results) if (isAudit(value)) entries.push(value);
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  const recent = entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_AUDIT);
  const keys = [...new Set(recent.filter((e) => isTestAction(e.action) && isString(e.key) && isString(e.team)).map((e) => e.key))];
  // Any unclear answer hides the component rather than failing the whole page.
  const open = await inBatches(keys, (key) => readIssue(deps.request, project, key).catch(() => null));
  const readable = new Set(keys.filter((_, i) => open[i] !== null));
  return recent.map(({ action, actor, at, detail, key, team }) => {
    if (!isTestAction(action)) return { action, actor, at, detail };
    const shown = readable.has(key) && isString(team);
    return { action, actor, at, detail: shown ? TEST_SHOWN[action](team) : TEST_HIDDEN[action] };
  });
}

// ---- governed writes: validated and committed against one project version (see kvs-store.mjs) ----

const MAX_ATTEMPTS = 3;
const BUSY = 'Another change was saved at the same time. Reload and try again.';

/**
 * Runs `write(commit)` from a fresh project version, read before anything the write validates. `commit(sets, deletes)`
 * lands only if no other governed write of the project landed since; otherwise the whole write runs again from a new
 * version, so it revalidates what changed (a stale revision is then refused with its own message).
 */
async function governed(deps, project, write) {
  for (let attempt = 1; ; attempt += 1) {
    const version = await deps.store.version(project.id);
    try {
      return await write((sets, deletes = []) => deps.store.commit(sets, deletes, { project: project.id, version }));
    } catch (error) {
      if (!(error instanceof StoreConflict)) throw error;
      if (attempt === MAX_ATTEMPTS) throw refuse(BUSY);
    }
  }
}

const ruleDetail = (rule) => `"${rule.term}" → ${rule.team}`;

// ---- active rules: one record per approval, `rule:<project id>:<server id>`; pausing marks that record ----

const rulePrefix = (project) => `rule:${project.id}:`;
const isActivation = (v, id) => isObject(v) && v.id === id && isString(v.term) && ruleTerm(v.term) === v.term && isString(v.team) && isString(v.at);

/** Every activation of this project, paused ones included. Refuses rather than drop a page: a lost pause would reactivate a rule. */
async function activations(deps, project) {
  const prefix = rulePrefix(project);
  const found = [];
  let cursor;
  for (let page = 0; ; page += 1) {
    if (page === MAX_STORE_PAGES) throw refuse('Too many routing rules to list.');
    const { results = [], nextCursor } = (await deps.store.query({ prefix, cursor })) ?? {};
    for (const { key, value } of results) if (isActivation(value, key.slice(prefix.length))) found.push(value);
    if (!nextCursor) return found;
    cursor = nextCursor;
  }
}

const activeRules = async (deps, project) => currentRules(await activations(deps, project));

async function pauseRule(deps, project, payload, accountId, commit) {
  await requireAdmin(deps, project, accountId, 'pause a rule');
  const id = isString(payload.id) && RULE_ID.test(payload.id) ? payload.id : null;
  const rule = id === null ? undefined : (await activeRules(deps, project)).find((r) => r.id === id);
  if (!rule) throw refuse('This rule is no longer active. Reload to see the current rules.');
  // Only the fields of the activation just re-read are written back, so nothing stale or foreign is copied.
  const record = await deps.store.get(`${rulePrefix(project)}${id}`);
  if (!isActivation(record, id) || record.pausedAt !== undefined) throw refuse('This rule is no longer active. Reload to see the current rules.');
  const at = deps.now().toISOString();
  const kept = { term: record.term, team: record.team, at: record.at, id, ...(isString(record.actor) ? { actor: record.actor } : {}) };
  const actor = await authorOf(deps, project, accountId);
  await commit([
    [`${rulePrefix(project)}${id}`, { ...kept, pausedAt: at, pausedBy: actor }],
    audit(project, { action: 'pause', actor, at, detail: ruleDetail(rule) }),
  ]);
  return { ok: true, activeRules: await activeRules(deps, project) };
}

async function routing(deps, project, accountId) {
  const [data, teams, history, rules, trail, manage] = await Promise.all([
    collect(deps, project), projectTeams(deps.request, project), ruleHistory(deps, project), activeRules(deps, project),
    auditTrail(deps, project), canManage(deps, project, accountId),
  ]);
  const testOf = new Map(data.tests.map((t) => [t.key, t]));
  return {
    ok: true,
    teams,
    scanned: data.scanned,
    limit: SCAN_LIMIT,
    truncated: data.truncated,
    excluded: data.excluded,
    decisions: data.decisions.map((d) => ({ ...d, revision: data.revisions[d.key], test: testOf.get(d.key) ?? null })),
    tests: data.tests,
    corrections: corrections(data.decisions, data.tests),
    patterns: recurringPatterns(data.decisions, data.tests),
    history,
    activeRules: rules,
    canManage: manage,
    audit: trail,
  };
}

function parseRule(payload, teams) {
  const rule = isObject(payload.rule) ? payload.rule : {};
  const term = ruleTerm(rule.term);
  if (term === null) throw refuse('Write the rule with one title word or two adjacent words, such as "state store".');
  if (!isString(rule.team) || !teams.includes(rule.team)) throw refuse('Choose a component of this project for the rule.');
  return { term, team: rule.team };
}

async function evaluateRule(deps, project, payload) {
  const teams = await projectTeams(deps.request, project);
  const rule = parseRule(payload, teams);
  const [data, active] = await Promise.all([collect(deps, project), activeRules(deps, project)]);
  const report = { ...simulate(rule, data.decisions, data.tests), scanned: data.scanned, truncated: data.truncated, excluded: data.excluded };
  // A test on a ticket this user cannot open may contradict the rule. Never name it, never approve over it.
  if (data.hidden > 0) report.blockers = [...report.blockers, 'Some shared tests are on tickets you cannot open (restricted, moved or deleted), so someone who can open them must decide.'];
  // A replacement supersedes the same term. A different term can leave a ticket without advice.
  report.conflictingKeys = conflictingKeys(report, active);
  report.support = supportOf(report);
  // Same data, same limits: never offered when a shared test is hidden or outside the measure.
  report.alternative = saferAlternative(report, data.decisions, data.tests, { hidden: data.hidden, active });
  return { report, revision: await revision([report, active]) };
}

async function measure(deps, project, payload) {
  return { ok: true, ...await evaluateRule(deps, project, payload) };
}

async function decide(deps, project, payload, accountId, commit) {
  await requireAdmin(deps, project, accountId, 'approve or reject a rule');
  if (payload.choice !== 'approve' && payload.choice !== 'reject') throw refuse('Choose approve or reject.');
  const reason = isString(payload.reason) ? payload.reason.trim() : '';
  if (reason.length > MAX_REASON) throw refuse(`Reason is at most ${MAX_REASON} characters.`);
  const { report, revision: measured } = await evaluateRule(deps, project, payload);
  if (payload.revision !== measured) throw refuse('Tickets or shared tests changed since this measure. Measure the rule again before deciding.');
  if (payload.choice === 'approve') {
    if (report.blockers.length) throw refuse(`Approval is blocked. ${report.blockers.join(' ')}`);
    if (report.counts.breaks > 0 && reason === '') throw refuse(`Explain why changing ${report.counts.breaks} decision${report.counts.breaks === 1 ? '' : 's'} recorded in Jira is acceptable.`);
  }
  const at = deps.now().toISOString();
  const actor = await authorOf(deps, project, accountId);
  const entry = { choice: payload.choice, rule: report.rule, text: report.text, reason, at, counts: report.counts, measured: report.measured, revision: measured, actor };
  const writes = [
    [`${historyPrefix(project)}${at}:${measured.slice(0, 8)}`, entry],
    audit(project, { action: payload.choice, actor, at, detail: ruleDetail(report.rule) }),
  ];
  if (payload.choice === 'approve') {
    // A new record per approval: it supersedes the term's previous rule, and a pause never uncovers an older one.
    const id = await revision([project.id, report.rule, at, measured]);
    writes.push([`${rulePrefix(project)}${id}`, { ...report.rule, at, id, actor }]);
  }
  await commit(writes);
  return { ok: true, decision: entry, history: await ruleHistory(deps, project), activeRules: await activeRules(deps, project) };
}

const WRITES = ['save', 'decide', 'pauseRule', 'retireTest'];
const OPS = ['inspect', 'list', 'exportTests', 'check', 'routing', 'simulate', 'suggest', ...WRITES];

async function run(deps, payload, context) {
  if (!isObject(payload) || !OPS.includes(payload.op)) throw refuse('Unknown request.');
  const project = await verifyProject(deps.request, context);
  const accountId = accountOf(context);
  if (WRITES.includes(payload.op) && accountId === null) throw refuse('Takeover could not confirm who you are. Reload the page.');
  if (payload.op === 'exportTests') return exportTests(deps, project, accountId);
  if (payload.op === 'list') return list(deps, project, accountId);
  if (payload.op === 'routing') return routing(deps, project, accountId);
  if (payload.op === 'simulate') return measure(deps, project, payload);
  if (payload.op === 'decide') return governed(deps, project, (commit) => decide(deps, project, payload, accountId, commit));
  if (payload.op === 'suggest') return suggest(deps, project, payload);
  if (payload.op === 'pauseRule') return governed(deps, project, (commit) => pauseRule(deps, project, payload, accountId, commit));
  const key = issueKey(project, payload.key);
  if (payload.op === 'inspect') return inspectView(deps, project, key, context.cloudId, accountId);
  if (payload.op === 'save') return governed(deps, project, (commit) => save(deps, project, key, payload, accountId, commit));
  if (payload.op === 'retireTest') return governed(deps, project, (commit) => retireTest(deps, project, key, payload, accountId, commit));
  return check(deps, project, key, payload);
}

/**
 * @param {{ request: (path: string) => Promise<{status: number, json(): Promise<unknown>}>,
 *   store: { get(key: string): Promise<unknown>,
 *     query(q: {prefix: string, cursor?: string}): Promise<{results: {key: string, value: unknown}[], nextCursor?: string}>,
 *     version(projectId: string): Promise<number>,
 *     commit(sets: [string, unknown][], deletes: string[], guard: {project: string, version: number}): Promise<void> },
 *   `commit` rejects with `StoreConflict` when the project left `guard.version`; nothing is written then.
 *   A store with only `get`, `query`, `set`, `delete` (and optionally `commit(sets, deletes)`) is accepted for offline
 *   use and guarded within the process (`guardInProcess`).
 *   now?: () => Date, pseudonymKey?: (projectId: string) => Promise<string> }} deps
 * `pseudonymKey` returns the project's secret for author names; the default fixed key is for tests only.
 */
export function createProject({ request, store, graph, now = () => new Date(), pseudonymKey = async () => 'unkeyed' }) {
  // Forge passes `createKvsStore`; an in-memory store without `version` is guarded within this process only.
  const deps = { request, store: typeof store.version === 'function' ? store : guardInProcess(store), graph, now, pseudonymKey };
  return async ({ payload, context } = {}) => {
    try {
      return await run(deps, payload, context);
    } catch (error) {
      // Only our own messages reach the UI; Jira bodies, store and network errors never do.
      return { ok: false, error: error instanceof Refusal ? error.message : 'Something went wrong, try again.' };
    }
  };
}
