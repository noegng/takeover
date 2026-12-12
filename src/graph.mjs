/**
 * Optional Teamwork Graph context for the one Jira ticket Takeover inspects: parent, blockers, blocked items, goals.
 *
 * Read-only, as the user (`api.asUser().requestTeamworkGraph`), one GraphQL request per ticket, curated queries only
 * (`jiraWorkItemHierarchy`, `jiraWorkItemGoals`): no Cypher, no registration. Fail-soft: never throws, the caller
 * shows nothing when `ok` is false. An empty answer is ambiguous (no link, or a scope the admin did not grant).
 * Docs: developer.atlassian.com/platform/teamwork-graph/curated-queries/ and .../scopes/ (Preview, may change).
 */

const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_ID = /^[1-9]\d{0,17}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,254}-[1-9]\d{0,9}$/;
const ARI = /^ari:cloud:[a-z-]+:[A-Za-z0-9-]*:[A-Za-z0-9/_:.-]{1,200}$/;
const WEB_URL = /^https:\/\/[^\s"<>]{1,500}$/;

/** Per-section cap; curated queries cap `first` at 25. */
export const MAX_ITEMS = 10;
const MAX_TEXT = 200;

const ITEM = 'id key summary webUrl status { name }';
const section = (field, extra, fragment) =>
  `${field}(id: $id${extra}, first: ${MAX_ITEMS}) { edges { node { ${fragment} } } pageInfo { hasNextPage } }`;

/** Aliases tell the kinds apart: the hierarchy node does not say whether it is a parent or a blocker. */
export const TICKET_GRAPH_QUERY = `query takeover_ticketGraph($id: ID!) {
  parent: ${section('jiraWorkItemHierarchy', ', kinds: [PARENT]', `... on JiraWorkItem { ${ITEM} }`)}
  blockedBy: ${section('jiraWorkItemHierarchy', ', kinds: [BLOCKED_BY]', `... on JiraWorkItem { ${ITEM} }`)}
  blocks: ${section('jiraWorkItemHierarchy', ', kinds: [BLOCKS]', `... on JiraWorkItem { ${ITEM} }`)}
  goals: ${section('jiraWorkItemGoals', '', '... on AtlassianGoal { id key name url archived }')}
}`;

/** Manifest scopes this query needs: one per object type read, intermediate hops included. */
export const GRAPH_SCOPES = Object.freeze(['read:graph:issue:jira', 'read:graph:issue-status:jira', 'read:graph:goal:atlassian']);

/** Graph text is untrusted: printable, single line, bounded. */
function clean(value) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, MAX_TEXT);
  return text || null;
}

const pick = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);

function toItem(node) {
  const id = pick(node?.id, ARI);
  const key = pick(node?.key, ISSUE_KEY);
  if (!id || !key) return null;
  return { id, key, summary: clean(node.summary), status: clean(node.status?.name), url: pick(node.webUrl, WEB_URL) };
}

function toGoal(node) {
  const id = pick(node?.id, ARI);
  const name = clean(node?.name);
  if (!id || !name || node.archived === true) return null;
  return { id, key: clean(node.key), name, url: pick(node.url, WEB_URL) };
}

/** Valid, distinct nodes other than the ticket itself; `truncated` when the graph holds more than we keep. */
function readSection(connection, toValue, selfAri) {
  const edges = Array.isArray(connection?.edges) ? connection.edges : [];
  const values = [];
  const seen = new Set([selfAri]);
  for (const edge of edges) {
    const value = toValue(edge?.node);
    if (!value || seen.has(value.id)) continue;
    seen.add(value.id);
    values.push(value);
  }
  return { values: values.slice(0, MAX_ITEMS), truncated: connection?.pageInfo?.hasNextPage === true || values.length > MAX_ITEMS };
}

/**
 * @param {(query: string, variables: object, operationName: string)
 *   => Promise<{ok: boolean, status?: number, json: () => Promise<unknown>}>} request
 *   wire as `(q, v, o) => api.asUser().requestTeamworkGraph(q, v, o)`
 * @returns {(ticket: {cloudId: string, issueId: string | number}) => Promise<
 *   | {ok: true, parent: Item | null, blockedBy: Item[], blocks: Item[], goals: Goal[], truncated: boolean, partial: boolean}
 *   | {ok: false, reason: 'invalid-ticket' | 'unavailable'}>}
 *   Item = {id, key, summary, status, url}; Goal = {id, key, name, url}; null fields when the graph omits them.
 */
export function createTicketGraph(request) {
  return async function readTicketGraph(ticket) {
    const cloudId = pick(ticket?.cloudId, CLOUD_ID);
    const issueId = pick(String(ticket?.issueId ?? ''), ISSUE_ID);
    if (!cloudId || !issueId) return { ok: false, reason: 'invalid-ticket' };
    const id = `ari:cloud:jira:${cloudId}:issue/${issueId}`;

    let body;
    try {
      const response = await request(TICKET_GRAPH_QUERY, { id }, 'takeover_ticketGraph');
      if (!response?.ok) return { ok: false, reason: 'unavailable' };
      body = await response.json();
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    const data = body?.data;
    if (!data || typeof data !== 'object') return { ok: false, reason: 'unavailable' };

    const parent = readSection(data.parent, toItem, id);
    const blockedBy = readSection(data.blockedBy, toItem, id);
    const blocks = readSection(data.blocks, toItem, id);
    const goals = readSection(data.goals, toGoal, id);
    return {
      ok: true,
      parent: parent.values[0] ?? null,
      blockedBy: blockedBy.values,
      blocks: blocks.values,
      goals: goals.values,
      truncated: [blockedBy, blocks, goals].some((s) => s.truncated),
      partial: Array.isArray(body.errors) && body.errors.length > 0,
    };
  };
}
