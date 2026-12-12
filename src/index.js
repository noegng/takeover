// Forge entry point (manifest: `function.handler: index.handler`). Wiring only: the logic lives in
// the .mjs modules next to it and is unit-tested with fakes.
import resolverModule from '@forge/resolver';
import api, { assumeTrustedRoute } from '@forge/api';
import { createForgeDeps } from './forge-adapter.mjs';
import { createResolver } from './resolver.mjs';

import { kvs, WhereConditions } from '@forge/kvs';
import { createTicketGraph } from './graph.mjs';
import { createProject } from './project.mjs';
import { createRovoCheck } from './rovo.mjs';
import { createPseudonymKey } from './pseudonym-key.mjs';

// The optional replay client needs a Forge runtime and must only load after the billing gate.
const chat = async prompt => (await import('@forge/llm')).chat(prompt);
const deps = createForgeDeps({ api, assumeTrustedRoute, chat, env: process.env });
const store = {
  get: key => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: key => kvs.delete(key),
  // A governed change and its audit line land together or not at all.
  commit(sets, deletes = []) {
    const transaction = kvs.transact();
    for (const [key, value] of sets) transaction.set(key, value);
    for (const key of deletes) transaction.delete(key);
    return transaction.execute();
  },
  query({ prefix, cursor }) {
    const query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    return (cursor ? query.cursor(cursor) : query).getMany();
  },
};
const graph = process.env.TAKEOVER_GRAPH === 'true'
  ? createTicketGraph((query, variables, operation) => api.asUser().requestTeamworkGraph(query, variables, operation))
  : undefined;
const pseudonymKey = createPseudonymKey(kvs);
const project = createProject({ request: deps.requestJira, store, graph, pseudonymKey });
// Node ESM wraps the CommonJS constructor in .default. Some bundlers already unwrap it.
const Resolver = resolverModule.default ?? resolverModule;
export const handler = createResolver(Resolver, deps, project);
export const rovoCheck = createRovoCheck(project, deps.requestJira);
