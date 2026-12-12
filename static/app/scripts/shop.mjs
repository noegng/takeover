import { createProject } from '../../../src/project.mjs';

const PROJECT = { id: '10000', key: 'SHOP' };

/** One issue per CSV row, SHOP-1 first; later rows were updated later, as Jira lists the newest first. */
function shopIssues(csv) {
  return csv.trim().split('\n').slice(1).map((line, i) => {
    const [summary, component] = line.split(',');
    const n = i + 1;
    const at = `2026-12-12T09:0${n}:00.000+0000`;
    return {
      body: { id: String(10000 + n), key: `SHOP-${n}`, fields: { summary, created: at, updated: at, project: { id: PROJECT.id }, components: [{ name: component }] } },
      histories: [{ created: at, items: [{ field: 'Component', fieldId: 'components', fieldtype: 'jira', fromString: null, toString: component }] }],
    };
  });
}

/** `request(path)` and the extension context the `project` resolver expects (a demo admin account), plus an in-memory store. */
function fakeShop(csv) {
  const issues = new Map(shopIssues(csv).map((issue) => [issue.body.key, issue]));
  const components = [...new Set([...issues.values()].map((i) => i.body.fields.components[0].name))].sort();
  const reply = (status, body = {}) => ({ status, json: async () => structuredClone(body) });
  const request = async (path) => {
    const url = new URL(path, 'https://jira.invalid');
    // The demo visitor is this project's administrator: every governed action stays reachable.
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER_PROJECTS: { key: 'ADMINISTER_PROJECTS', havePermission: url.searchParams.get('projectId') === PROJECT.id } } });
    if (url.pathname === '/rest/api/3/project/SHOP') return reply(200, PROJECT);
    if (url.pathname === '/rest/api/3/project/SHOP/components') return reply(200, components.map((name) => ({ name })));
    if (url.pathname === '/rest/api/3/search/jql') return reply(200, { issues: [...issues.values()].map((i) => i.body).reverse(), isLast: true });
    const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)(\/changelog)?$/);
    const found = m ? issues.get(m[1]) : undefined;
    if (!found) return reply(404);
    return m[2] ? reply(200, { startAt: 0, total: 1, isLast: true, values: found.histories }) : reply(200, found.body);
  };
  const map = new Map();
  const store = {
    get: async (k) => structuredClone(map.get(k)),
    set: async (k, v) => { map.set(k, structuredClone(v)); },
    delete: async (k) => { map.delete(k); },
    query: async ({ prefix }) => ({ results: [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, value: structuredClone(map.get(key)) })) }),
  };
  return { request, store, context: { extension: { project: PROJECT }, accountId: 'shopflow-demo-admin' } };
}

/** The real `project` resolver bound to the SHOP double: `(payload) => reply`, state kept in memory. */
export function shopProject(csv) {
  const shop = fakeShop(csv);
  const project = createProject({ request: shop.request, store: shop.store });
  return (payload) => project({ payload, context: shop.context });
}
