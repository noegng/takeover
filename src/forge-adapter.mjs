/**
 * Binds the platform pieces (`@forge/api`, `@forge/llm`) to the shapes the backend expects.
 * They are injected so this file is testable without the Forge runtime.
 */

// All paths come from the project reader or replay lab, never directly from the UI.
const PROJECT_PATH = /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]*(?:\/components)?$/;
// One search shape only: the project loop's JQL, percent-encoded, with a field list and a bounded page.
const SEARCH_PATH = /^\/rest\/api\/3\/search\/jql\?jql=[A-Za-z0-9%._~*'()!-]+&fields=[a-z,]+&maxResults=\d{1,3}$/;
// The project-admin check behind governance: one permission, one numeric project id.
const ADMIN_PATH = /^\/rest\/api\/3\/mypermissions\?projectId=\d{1,18}&permissions=ADMINISTER_PROJECTS$/;
const ALLOWED_PATH = /^\/rest\/api\/3\/issue\/[A-Za-z0-9_-]+(?:\/changelog\?startAt=\d+&maxResults=\d+|\?fields=[a-z,]+)$/;

/**
 * @param {object} forge
 * @param {{asUser: () => {requestJira: Function}}} forge.api default export of `@forge/api`
 * @param {(path: string) => unknown} forge.assumeTrustedRoute from `@forge/api`
 * @param {Function} forge.chat from `@forge/llm`
 * @param {Record<string, string | undefined>} [forge.env] `process.env` of the Forge function (`forge variables set`)
 */
export function createForgeDeps({ api, assumeTrustedRoute, chat, env = {} }) {
  return {
    chat,
    /** The developer's explicit consent to pay for model calls on this deployment; anything but the exact string "true" is no. */
    allowBilled: env.SKILL_REPLAY_ALLOW_BILLED === 'true',
    /** GET as the user who opened the page: Jira permissions of that user apply, the app never reads for itself. */
    async requestJira(path) {
      if (typeof path !== 'string' || ![ALLOWED_PATH, PROJECT_PATH, SEARCH_PATH, ADMIN_PATH].some((p) => p.test(path))) throw new Error(`refusing Jira path: ${String(path).slice(0, 80)}`);
      // `route` cannot build a path from a ready string; the pattern above is what makes it trustworthy.
      return api.asUser().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } });
    },
  };
}
