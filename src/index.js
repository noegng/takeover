// Forge entry point (manifest: `function.handler: index.handler`). Wiring only: the logic lives in
// the .mjs modules next to it and is unit-tested with fakes.
import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute } from '@forge/api';
import { chat } from '@forge/llm';
import { createForgeDeps } from './forge-adapter.mjs';
import { createResolver } from './resolver.mjs';

import { kvs, WhereConditions } from '@forge/kvs';
import { createTicketGraph } from './graph.mjs';
import { createProject } from './project.mjs';
import { createRovoCheck } from './rovo.mjs';

const deps = createForgeDeps({ api, assumeTrustedRoute, chat, env: process.env });
const store = {
  get: key => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  query({ prefix, cursor }) {
    const query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    return (cursor ? query.cursor(cursor) : query).getMany();
  },
};
const graph = process.env.TAKEOVER_GRAPH === 'true'
  ? createTicketGraph((query, variables, operation) => api.asUser().requestTeamworkGraph(query, variables, operation))
  : undefined;
const project = createProject({ request: deps.requestJira, store, graph });
export const handler = createResolver(Resolver, deps, project);
export const rovoCheck = createRovoCheck(project, deps.requestJira);
