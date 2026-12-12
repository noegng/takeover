import { runReplay } from './run-replay.mjs';

export const RESOLVER_FUNCTION_KEY = 'runReplay';

/** @param {new () => {define: Function, getDefinitions: Function}} Resolver `@forge/resolver` default export */
export function createResolver(Resolver, deps, project) {
  const resolver = new Resolver();
  // Errors thrown here reach the UI as the rejection of `invoke('runReplay', …)`.
  resolver.define(RESOLVER_FUNCTION_KEY, ({ payload }) => runReplay(payload, deps));
  if (project) resolver.define('project', project);
  return resolver.getDefinitions();
}
