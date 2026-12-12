#!/usr/bin/env node
// Renders manifest.yml from manifest.template.yml with the REAL app id issued by `forge register`.
// Usage: node scripts/setup-manifest.mjs --app-id ari:cloud:ecosystem::app/<uuid>
//    or: FORGE_APP_ID=ari:cloud:ecosystem::app/<uuid> node scripts/setup-manifest.mjs
// --prepare-registration writes an unregistered manifest offline. No network or deployment.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const PLACEHOLDER = '__FORGE_APP_ID__';
const APP_ID = /^ari:cloud:ecosystem::app\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export class SetupError extends Error {}

/** An app id is an ARI naming a UUID. Format only: that this app exists is for `forge deploy` to confirm. */
export function assertAppId(value) {
  const match = typeof value === 'string' ? APP_ID.exec(value) : null;
  if (!match) {
    throw new SetupError('A real app id is required: ari:cloud:ecosystem::app/<uuid>. Get it with `forge register` (see README).');
  }
  if (match[1] === NIL_UUID) throw new SetupError('The all-zero id is a placeholder, not an app id.');
  return value;
}

export function renderManifest(template, appId, graphScopes = []) {
  assertAppId(appId);
  if (template.split(PLACEHOLDER).length !== 2) throw new SetupError(`The template must contain ${PLACEHOLDER} exactly once.`);
  const scopes = graphScopes.map(scope => `    - ${scope}`);
  const permissions = ['    - storage:app', ...scopes].join('\n');
  return template.replace(PLACEHOLDER, appId).replace('    - storage:app', permissions);
}

// The original replay lab is kept in the source template only.
export function takeoverTemplate(template) {
  const clean = template.replace(/^  llm:\n(?:    [^\n]*\n)+/m, '');
  if (/^\s*llm\s*:/m.test(clean)) throw new SetupError('Unexpected Forge LLM declaration.');
  return clean;
}

export function parseArgs(argv, env = {}) {
  const i = argv.indexOf('--app-id');
  const extra = i === -1 ? argv : argv.filter((arg, index) => index !== i && index !== i + 1);
  if (extra.length > 0 || (i !== -1 && argv[i + 1] === undefined)) throw new SetupError('usage: setup-manifest --app-id <ari:cloud:ecosystem::app/uuid>');
  return i === -1 ? env.FORGE_APP_ID : argv[i + 1];
}

export function main(argv, env, root, log, scopes = []) {
  const template = takeoverTemplate(readFileSync(new URL('manifest.template.yml', root), 'utf8'));
  if (argv.length === 1 && argv[0] === '--prepare-registration') {
    const draft = template.replace(`  id: '${PLACEHOLDER}'`, '');
    if (draft === template || draft.includes(PLACEHOLDER)) throw new SetupError('Unexpected app id template.');
    try {
      writeFileSync(new URL('manifest.yml', root), draft.trimEnd() + '\n', { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') throw new SetupError('Keeping existing manifest.yml. Nothing changed.');
      throw error;
    }
    log('Prepared manifest.yml without an app id or Forge LLM. No registration or deployment performed.');
    return;
  }
  const manifest = renderManifest(template, parseArgs(argv, env), scopes);
  writeFileSync(new URL('manifest.yml', root), manifest);
  log('manifest.yml written.');
  if (!existsSync(new URL('static/app/dist/index.html', root))) {
    log('Warning: static/app/dist/index.html is missing. Build the Custom UI (cd static/app && npm run build) before `forge deploy`.');
  }
  log('Forge LLM module excluded. No deployment performed. Other Forge services may incur costs.');
}

if (import.meta.main) {
  try {
    const scopes = process.env.TAKEOVER_GRAPH === 'true' ? (await import('../src/graph.mjs')).GRAPH_SCOPES : [];
    main(process.argv.slice(2), process.env, new URL('../', import.meta.url), console.log, scopes);
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
