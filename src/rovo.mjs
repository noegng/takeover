/**
 * Rovo action `check-team` (actionVerb GET): does the team proposed for a Jira ticket respect the team decision?
 * Without a team input, it asks instead which team the ticket should go to (server op `suggest`, by key only).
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
const MAX_LISTED = 5;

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

/** A value the agent will read between double quotes. */
function quoted(value) {
  return `"${clean(value, MAX_TEAM_LENGTH).replace(/"/g, "'")}"`;
}

function refuse(reason, mode) {
  // Server reasons are full sentences ("Ticket not found or not accessible."): one period, not two.
  const why = clean(reason, 200).replace(/\.+$/, '');
  return mode === 'suggest'
    ? `SUGGESTION REFUSED: ${why}. No team was suggested; do not guess one.`
    : `CHECK REFUSED: ${why}. No verdict was produced; do not guess one.`;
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

/** Only an omitted team asks for a suggestion: a team given but unusable is refused, never dropped. */
function pickTeam(payload) {
  if (typeof payload?.team !== 'string') throw new RovoCheckError('the proposed team must be text');
  const team = clean(payload.team, MAX_TEAM_LENGTH + 1);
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

const isText = (value) => typeof value === 'string' && clean(value, MAX_TEAM_LENGTH) !== '';

/** ActiveRule[] from the server, [] when absent, null when malformed. Only term and team are ever phrased. */
function activeRules(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const ok = value.every((m) => m !== null && typeof m === 'object' && ['term', 'team', 'at', 'id'].every((f) => isText(m[f])));
  return ok ? value : null;
}

function listed(items) {
  const shown = items.slice(0, MAX_LISTED).join(', ');
  return items.length > MAX_LISTED ? `${shown}, and ${items.length - MAX_LISTED} more` : shown;
}

const ruleTerms = (matches) => `approved title rule${matches.length === 1 ? '' : 's'} ${listed(matches.map((m) => quoted(m.term)))}`;
const teamsFrom = (matches) => listed(matches.map((m) => `${quoted(m.team)} from ${quoted(m.term)}`));

/** Rules backing `team` for source 'rule', or null when they do not all name that team. */
function ruleMatches(result) {
  const matches = activeRules(result.matches);
  if (!isText(result.team) || !matches?.length || matches.some((m) => m.team !== result.team)) return null;
  return matches;
}

/** Why a person must choose (source conflict or unavailable, never a team), or null when the answer is incoherent. */
function humanNeeded(result) {
  const matches = activeRules(result.matches);
  if (result.team !== null || !matches) return null;
  if (result.source === 'conflict' && new Set(matches.map((m) => m.team)).size >= 2) {
    return `approved rules point to different teams (${teamsFrom(matches)})`;
  }
  if (result.source === 'unavailable' && matches.length === 1) {
    return `approved rule ${quoted(matches[0].term)} targets team ${quoted(matches[0].team)}, which no longer exists as a component`;
  }
  if (result.source === 'unavailable' && matches.length > 1) {
    return `approved rules target teams that no longer exist as components (${teamsFrom(matches)})`;
  }
  return null;
}

const capitalized = (text) => text[0].toUpperCase() + text.slice(1);
const NO_TEST = 'No protected test covers this ticket.';
const CHOOSE = 'a person must choose the team';

/** The line for a `suggest` answer: a team only from a protected test or an approved rule. Null when incoherent. */
function suggestionLine(result, key) {
  if (result?.ok !== true) return null;
  if (result.source === 'test' && isText(result.team) && activeRules(result.matches)) {
    return `SUGGESTION: TEAM ${quoted(result.team)} for ${key}. Source: a protected test recorded on this ticket.`;
  }
  if (result.source === 'rule') {
    const matches = ruleMatches(result);
    return matches && `SUGGESTION: TEAM ${quoted(result.team)} for ${key}. Source: ${ruleTerms(matches)}. ${NO_TEST}`;
  }
  if (result.source === 'none' && result.team === null && activeRules(result.matches)) {
    return `SUGGESTION: NONE for ${key}. No protected test or approved rule covers it; ${CHOOSE}. Do not guess one.`;
  }
  const why = humanNeeded(result);
  return why && `SUGGESTION: NONE for ${key}. ${capitalized(why)}; ${CHOOSE}. Do not guess one.`;
}

/** The line for a `check` answer: legacy test verdicts unchanged, rule-based verdicts phrased apart. Null when incoherent. */
function verdictLine(result, key, team) {
  if (result?.ok !== true || !VERDICTS.has(result.verdict)) return null;
  const { verdict, source } = result;
  const head = `VERDICT: ${verdict.toUpperCase()}. Team ${quoted(team)} for ${key}`;
  if (source === undefined) {
    return `${head} ${SENTENCES[verdict]}.`;
  }
  if (source === 'rule' && verdict !== 'untested') {
    const matches = ruleMatches(result);
    if (!matches || (verdict === 'pass') !== (result.team === team)) return null;
    return verdict === 'pass'
      ? `${head} matches ${ruleTerms(matches)}. ${NO_TEST}`
      : `${head} does not match ${ruleTerms(matches)}, which recommends team ${quoted(result.team)}. ${NO_TEST}`;
  }
  const why = verdict === 'untested' ? humanNeeded(result) : null;
  return why && `${head} cannot be checked: ${why}; ${CHOOSE}.`;
}

/**
 * @param {(req: {payload: {op: 'check', key: string, team: string} | {op: 'suggest', key: string},
 *   context: {extension: {project: {id: string, key: string}}}}) => Promise<object>} project
 *   check answers {ok, verdict, tests, source?, team?, matches?}; suggest answers {ok, source, team, matches}
 *   (ROUTING-V2.md); {ok: false, error} on refusal.
 * @param {(path: string) => Promise<{ok: boolean, json: () => Promise<unknown>}>} [request] GET as the invoking user
 * @returns {(payload: object, context: object) => Promise<string>} the Rovo action handler
 */
export function createRovoCheck(project, request) {
  if (typeof project !== 'function') throw new TypeError('createRovoCheck needs the project function');

  return async function rovoCheck(payload, context) {
    const mode = payload?.team === undefined ? 'suggest' : 'check';
    let key, team, ext;
    try {
      assertUser(context);
      key = pickKey(payload);
      if (mode === 'check') team = pickTeam(payload);
      ext = await resolveProject(ISSUE_KEY.exec(key)[1], payload, request);
    } catch (error) {
      return refuse(error instanceof RovoCheckError ? error.message : 'the ticket or its project could not be read', mode);
    }

    let result;
    try {
      const op = mode === 'check' ? { op: 'check', key, team } : { op: 'suggest', key };
      result = await project({ payload: op, context: { extension: { project: ext } } });
    } catch {
      return refuse(mode === 'check' ? 'the team decision could not be read' : 'the routing advice could not be read', mode);
    }
    if (result?.ok === false) return refuse(typeof result.error === 'string' ? result.error : `the ${mode} failed`, mode);

    if (mode === 'suggest') return suggestionLine(result, key) ?? refuse('the suggestion returned an unexpected answer', mode);
    return verdictLine(result, key, team) ?? refuse('the check returned an unexpected answer', mode);
  };
}
