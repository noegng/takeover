/**
 * Jira Cloud v3 reader: one issue + its complete changelog, reduced to a whitelist.
 *
 * Dependency-free and transport-agnostic. The caller injects `requestJira(path)`, which must
 * perform a GET on a Jira REST path (e.g. "/rest/api/3/issue/KEY?fields=...") and resolve to a
 * Response-like `{ status, json() }`. A Forge adapter can wrap `api.asUser().requestJira(route)`
 * so that every read runs with the permissions of the user; `createFetchRequestJira` below is
 * the plain Node `fetch` equivalent.
 *
 * The result has the shape of `GET /issue/{key}?expand=changelog`, minus everything not on the
 * whitelist (authors, other fields, other change content). Any condition that would make the
 * snapshot incomplete or inconsistent throws a `JiraReadError` instead of returning a partial one.
 */

export const ALLOWED_FIELDS = Object.freeze(['summary', 'priority', 'status', 'issuetype', 'created', 'updated']);

const ALLOWED_SET = new Set(ALLOWED_FIELDS);
const ISSUE_ID_PATTERN = /^(?:\d+|[A-Za-z][A-Za-z0-9_]*-\d+)$/;
const MAX_PAGE_SIZE = 100; // Jira's cap for the changelog endpoint
const DEFAULT_MAX_PAGES = 100;

export class JiraReadError extends Error {
  /**
   * @param {'invalid_input'|'permission_denied'|'not_found'|'request_failed'|'invalid_response'
   *   |'changelog_truncated'|'non_progress'|'page_limit_exceeded'|'issue_updated_during_fetch'} code
   */
  constructor(code, message, { status, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'JiraReadError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

const invalid = (message) => new JiraReadError('invalid_response', message);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value) => typeof value === 'string';

/** GET `path` and return the parsed JSON body. Response bodies never end up in error messages. */
async function getJson(requestJira, path) {
  let response;
  try {
    response = await requestJira(path);
  } catch (cause) {
    throw new JiraReadError('request_failed', `Jira request failed: ${path}`, { cause });
  }
  const status = response?.status;
  if (status === 401 || status === 403) {
    throw new JiraReadError('permission_denied', `Jira refused access (HTTP ${status}): ${path}`, { status });
  }
  if (status === 404) {
    throw new JiraReadError('not_found', `Jira returned 404 (missing, or hidden by permissions): ${path}`, { status });
  }
  if (!(status >= 200 && status < 300)) {
    throw new JiraReadError('request_failed', `Jira returned HTTP ${status}: ${path}`, { status });
  }
  try {
    return await response.json();
  } catch (cause) {
    throw new JiraReadError('invalid_response', `Jira response is not valid JSON: ${path}`, { cause });
  }
}

/** Copy only the listed string keys (plus an optional boolean) from an object field. */
function pickNamed(value, label, extraBoolean) {
  if (!isObject(value) || !isString(value.id) || !isString(value.name)) throw invalid(`${label} must be an object with id and name`);
  const out = { id: value.id, name: value.name };
  if (extraBoolean && typeof value[extraBoolean] === 'boolean') out[extraBoolean] = value[extraBoolean];
  return out;
}

function sanitizeIssue(raw) {
  if (!isObject(raw) || !isString(raw.id) || !isString(raw.key) || !isObject(raw.fields)) {
    throw invalid('issue response needs id, key and fields');
  }
  const f = raw.fields;
  for (const name of ['summary', 'created', 'updated']) {
    if (!isString(f[name])) throw invalid(`issue field ${name} is missing`);
  }
  const status = pickNamed(f.status, 'status');
  const category = f.status.statusCategory;
  if (isObject(category) && isString(category.key) && isString(category.name)) {
    status.statusCategory = { key: category.key, name: category.name };
  }
  return {
    id: raw.id,
    key: raw.key,
    fields: {
      summary: f.summary,
      priority: f.priority == null ? null : pickNamed(f.priority, 'priority'),
      status,
      issuetype: pickNamed(f.issuetype, 'issuetype', 'subtask'),
      created: f.created,
      updated: f.updated,
    },
  };
}

/** Field identity of a change item: `fieldId` when present, else the name of a *system* field. */
function itemFieldId(item) {
  if (isString(item.fieldId)) return item.fieldId;
  return item.fieldtype === 'jira' && isString(item.field) ? item.field.toLowerCase() : null;
}

function sanitizeItem(item) {
  const out = {};
  for (const key of ['field', 'fieldId', 'fieldtype', 'from', 'fromString', 'to', 'toString']) {
    if (isString(item[key]) || item[key] === null) out[key] = item[key];
  }
  return out;
}

function sanitizeHistory(raw) {
  if (!isObject(raw) || !isString(raw.id) || !isString(raw.created) || !Array.isArray(raw.items) || !raw.items.every(isObject)) {
    throw invalid('changelog entry needs id, created and items');
  }
  const items = raw.items.filter((item) => ALLOWED_SET.has(itemFieldId(item))).map(sanitizeItem);
  return { id: raw.id, created: raw.created, items };
}

function validateRequest(key, options) {
  if (typeof key !== 'string' || !ISSUE_ID_PATTERN.test(key)) {
    throw new JiraReadError('invalid_input', 'issue must be a key like PROJ-123 or a numeric id');
  }
  if (typeof options?.requestJira !== 'function') throw new JiraReadError('invalid_input', 'requestJira must be a function');
  const { pageSize = MAX_PAGE_SIZE, maxPages = DEFAULT_MAX_PAGES } = options;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new JiraReadError('invalid_input', `pageSize must be an integer in 1..${MAX_PAGE_SIZE}`);
  }
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new JiraReadError('invalid_input', 'maxPages must be a positive integer');
  return { pageSize, maxPages };
}

/**
 * @param {string} issueIdOrKey
 * @param {object} options
 * @param {(path: string) => Promise<{status: number, json(): Promise<unknown>}>} options.requestJira
 * @param {number} [options.pageSize=100] changelog entries requested per page (1..100)
 * @param {number} [options.maxPages=100] hard bound on changelog requests
 */
export async function readIssueSnapshot(issueIdOrKey, options) {
  const { pageSize, maxPages } = validateRequest(issueIdOrKey, options);
  const { requestJira } = options;
  const issuePath = `/rest/api/3/issue/${encodeURIComponent(issueIdOrKey)}`;
  const issueUrl = `${issuePath}?fields=${ALLOWED_FIELDS.join(',')}`;

  const issue = sanitizeIssue(await getJson(requestJira, issueUrl));

  const histories = [];
  const seen = new Set();
  let startAt = 0;
  let received = 0;
  let total;
  for (let pages = 0; ; pages += 1) {
    if (pages === maxPages) throw new JiraReadError('page_limit_exceeded', `changelog needs more than ${maxPages} pages`);

    const page = await getJson(requestJira, `${issuePath}/changelog?startAt=${startAt}&maxResults=${pageSize}`);
    if (!isObject(page) || !Array.isArray(page.values) || !Number.isInteger(page.total) || page.total < 0) {
      throw invalid('changelog page needs values and an integer total');
    }
    if (total !== undefined && page.total !== total) {
      throw new JiraReadError('issue_updated_during_fetch', 'changelog total changed between pages');
    }
    total = page.total;
    if (page.startAt !== startAt) throw new JiraReadError('non_progress', `asked for startAt=${startAt}, got ${page.startAt}`);

    for (const raw of page.values) {
      const history = sanitizeHistory(raw);
      if (seen.has(history.id)) throw invalid(`changelog entry ${history.id} returned twice`);
      seen.add(history.id);
      if (history.items.length > 0) histories.push(history);
    }
    received += page.values.length;
    startAt += page.values.length;

    if (received > total) throw invalid('changelog returned more entries than its total');
    if (received === total) break;
    if (page.values.length === 0) throw new JiraReadError('non_progress', `empty changelog page at startAt=${startAt} of ${total}`);
    if (page.isLast === true) throw new JiraReadError('changelog_truncated', `changelog ended after ${received} of ${total} entries`);
  }

  const recheck = sanitizeIssue(await getJson(requestJira, issueUrl));
  if (recheck.fields.updated !== issue.fields.updated) {
    throw new JiraReadError('issue_updated_during_fetch', 'issue was updated while its changelog was being read');
  }

  return {
    ...issue,
    changelog: { startAt: 0, maxResults: histories.length, total: histories.length, histories },
  };
}

/**
 * Plain Node `requestJira`: GET `baseUrl + path` with injected headers (auth lives with the caller,
 * never here). Only paths under /rest/api/3/ are accepted so a path can never redirect the request.
 */
export function createFetchRequestJira({ baseUrl, headers = {}, fetch: fetchImpl = globalThis.fetch }) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:') throw new Error('baseUrl must use https');
  const origin = base.origin;
  return async function requestJira(path) {
    if (typeof path !== 'string' || !path.startsWith('/rest/api/3/') || path.includes('..')) {
      throw new Error(`refusing Jira path: ${String(path)}`);
    }
    return fetchImpl(`${origin}${path}`, { method: 'GET', headers: { ...headers, Accept: 'application/json' } });
  };
}
