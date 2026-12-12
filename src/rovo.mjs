/**
 * Rovo action `check-team` (actionVerb GET): does the team proposed for a Jira ticket respect the team decision?
 *
 * Read-only and deterministic: no model call here, the Rovo agent only phrases the string this returns.
 * Inputs come from the agent (LLM-extracted, untrusted); identity and project come from the Forge context.
 * Docs: developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
 */

const ISSUE_KEY = /^([A-Z][A-Z0-9_]{0,254})-[1-9]\d{0,9}$/;
const PROJECT_ID = /^\d{1,18}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const MAX_TEAM_LENGTH = 100;
const VERDICTS = new Set(['pass', 'blocked', 'untested']);

const SENTENCES = {
  pass: 'passes: it matches the team decision',
  blocked: 'is blocked: it does not match the team decision',
  untested: 'is untested: no team decision covers this ticket yet',
};

export class RovoCheckError extends Error {}

/** Only printable text without line breaks reaches the agent, so a value cannot open a new "instruction" line. */
function clean(value, max) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, max);
}

function refuse(reason) {
  return `CHECK REFUSED: ${clean(reason, 200)}. No verdict was produced; do not guess one.`;
}

/** Rovo passes the invoking user's accountId in the function context; without it nothing runs as a known user. */
function assertUser(context) {
  const accountId = context?.accountId ?? context?.principal?.accountId;
  if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) {
    throw new RovoCheckError('no reliable user context (missing accountId), so Jira permissions cannot be applied');
  }
}

/** The explicit input wins when well formed; otherwise the issue the user is looking at (deterministic context). */
function pickKey(payload) {
  const input = typeof payload?.issueKey === 'string' ? payload.issueKey.trim().toUpperCase() : '';
  if (ISSUE_KEY.test(input)) return input;
  const fromContext = payload?.context?.jira?.issueKey;
  if (typeof fromContext === 'string' && ISSUE_KEY.test(fromContext)) return fromContext;
  throw new RovoCheckError('no valid Jira issue key (expected e.g. KAFKA-123)');
}

function pickTeam(payload) {
  const team = typeof payload?.team === 'string' ? clean(payload.team, MAX_TEAM_LENGTH + 1).replace(/"/g, "'") : '';
  if (!team) throw new RovoCheckError('no proposed team given');
  if (team.length > MAX_TEAM_LENGTH) throw new RovoCheckError(`team name longer than ${MAX_TEAM_LENGTH} characters`);
  return team;
}

/**
 * Project of the ticket: from the Rovo context when it names the same project, else GET as the user.
 * A user who cannot browse the project gets a 404 from Jira, hence a refusal.
 */
async function resolveProject(projectKey, payload, request) {
  const jira = payload?.context?.jira;
  if (jira?.projectKey === projectKey && PROJECT_ID.test(String(jira?.projectId ?? ''))) {
    return { id: String(jira.projectId), key: projectKey };
  }
  if (typeof request !== 'function') throw new RovoCheckError(`project ${projectKey} cannot be resolved from this context`);
  const response = await request(`/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  if (!response?.ok) throw new RovoCheckError(`project ${projectKey} not found or not visible to you`);
  const body = await response.json();
  if (body?.key !== projectKey || !PROJECT_ID.test(String(body?.id ?? ''))) {
    throw new RovoCheckError(`unexpected answer while resolving project ${projectKey}`);
  }
  return { id: String(body.id), key: projectKey };
}

/**
 * @param {(req: {payload: {op: 'check', key: string, team: string}, context: {extension: {project: {id: string, key: string}}}})
 *   => Promise<{ok: true, verdict: 'pass' | 'blocked' | 'untested'} | {ok: false, error: string}>} project
 * @param {(path: string) => Promise<{ok: boolean, json: () => Promise<unknown>}>} [request] GET as the invoking user
 * @returns {(payload: object, context: object) => Promise<string>} the Rovo action handler
 */
export function createRovoCheck(project, request) {
  if (typeof project !== 'function') throw new TypeError('createRovoCheck needs the project function');

  return async function rovoCheck(payload, context) {
    let key, team, ext;
    try {
      assertUser(context);
      key = pickKey(payload);
      team = pickTeam(payload);
      ext = await resolveProject(ISSUE_KEY.exec(key)[1], payload, request);
    } catch (error) {
      return refuse(error instanceof RovoCheckError ? error.message : 'the ticket or its project could not be read');
    }

    let result;
    try {
      result = await project({ payload: { op: 'check', key, team }, context: { extension: { project: ext } } });
    } catch {
      return refuse('the team decision could not be read');
    }
    if (result?.ok === false) return refuse(typeof result.error === 'string' ? result.error : 'the check failed');
    if (result?.ok !== true || !VERDICTS.has(result.verdict)) return refuse('the check returned an unexpected answer');

    return `VERDICT: ${result.verdict.toUpperCase()}. Team "${team}" for ${key} ${SENTENCES[result.verdict]}.`;
  };
}
