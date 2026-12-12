// Forge entry point (manifest: `function.handler: index.handler`). Wiring only: the logic lives in
// the .mjs modules next to it and is unit-tested with fakes.
import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute } from '@forge/api';
import { chat } from '@forge/llm';
import { createForgeDeps } from './forge-adapter.mjs';
import { createResolver } from './resolver.mjs';

export const handler = createResolver(Resolver, createForgeDeps({ api, assumeTrustedRoute, chat, env: process.env }));
