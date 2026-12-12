import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertAppId, parseArgs, renderManifest, takeoverTemplate, SetupError, PLACEHOLDER } from '../scripts/setup-manifest.mjs';

const REPO = new URL('../', import.meta.url);
const TEMPLATE = readFileSync(new URL('manifest.template.yml', REPO), 'utf8');
// A well-formed id for tests only: it names no real app.
const ID = 'ari:cloud:ecosystem::app/123e4567-e89b-42d3-a456-426614174000';

test('the template carries a placeholder, never an app id', () => {
  assert.ok(TEMPLATE.includes(`id: '${PLACEHOLDER}'`));
  assert.ok(!/ari:cloud:ecosystem/.test(TEMPLATE));
});

test('the generated manifest.yml is ignored by git, so a local setup never commits an app id', () => {
  // A local manifest.yml may exist after `npm run setup`; what matters is that it stays out of version control.
  const ignored = readFileSync(new URL('.gitignore', REPO), 'utf8').split('\n').map((line) => line.trim());
  assert.ok(ignored.includes('manifest.yml'), '.gitignore must list manifest.yml');
  assert.ok(!ignored.includes('manifest.template.yml') && !ignored.some((line) => line === '*.yml' || line === 'manifest*'), 'the template itself must stay tracked');
});

test('the template wires a project page, its resolver, the LLM module and a read-only Jira scope', () => {
  assert.match(TEMPLATE, /^  jira:projectPage:\n    - key: [\w-]+\n/m);
  assert.match(TEMPLATE, /resource: app\n/);
  assert.match(TEMPLATE, /resolver:\n {8}function: resolver\n/);
  assert.match(TEMPLATE, /- key: resolver\n {6}handler: index\.handler/);
  assert.match(TEMPLATE, /resources:\n {2}- key: app\n {4}path: static\/app\/dist\n/);
  assert.match(TEMPLATE, /^  llm:\n    - key: [\w-]+\n      model:\n        - claude\n/m);
  assert.match(TEMPLATE, /permissions:\n {2}scopes:\n {4}- read:jira-work\n/);
  assert.ok(!/write:|manage:/.test(TEMPLATE), 'the app only reads');
  assert.ok(!/external:|fetch:|egress/.test(TEMPLATE), 'no outbound network is declared');
});

test('the project page fills the viewport without Jira controls, in the template and the rendered manifest', () => {
  const page = /^  jira:projectPage:\n((?:    [^\n]*\n)+)/m.exec(TEMPLATE)?.[1] ?? '';
  assert.match(page, /^      layout: blank\n/m);
  assert.match(renderManifest(takeoverTemplate(TEMPLATE), ID), /title: Takeover\n      layout: blank\n/);
});

test('rendering fills the id once and leaves nothing else changed', () => {
  const out = renderManifest(TEMPLATE, ID);
  assert.ok(out.includes(`id: '${ID}'`));
  assert.ok(!out.includes(PLACEHOLDER));
  assert.equal(out.replace(ID, PLACEHOLDER), TEMPLATE);
});

test('anything but a well-formed app id is refused', () => {
  for (const bad of [undefined, null, '', 'abc', PLACEHOLDER, 'ari:cloud:ecosystem::app/', 'ari:cloud:ecosystem::app/not-a-uuid',
    'ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000', `${ID}\nextra`, `x${ID}`, ID.replace('app/', 'cloud/')]) {
    assert.throws(() => assertAppId(bad), SetupError, String(bad));
    assert.throws(() => renderManifest(TEMPLATE, bad), SetupError);
  }
  assert.throws(() => renderManifest(`${TEMPLATE}\n# ${PLACEHOLDER}`, ID), SetupError, 'placeholder must appear exactly once');
});

test('arguments: flag or environment, nothing else', () => {
  assert.equal(parseArgs(['--app-id', ID], {}), ID);
  assert.equal(parseArgs([], { FORGE_APP_ID: ID }), ID);
  assert.equal(parseArgs(['--app-id', ID], { FORGE_APP_ID: 'other' }), ID);
  assert.equal(parseArgs([], {}), undefined);
  assert.throws(() => parseArgs(['--app-id'], {}), SetupError);
  assert.throws(() => parseArgs(['--unknown'], { FORGE_APP_ID: ID }), SetupError);
  assert.throws(() => parseArgs(['--app-id', ID, '--force'], {}), SetupError);
});

test('the script refuses without an id, and writes manifest.yml with one (in a scratch copy)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-replay-setup-'));
  try {
    cpSync(new URL('scripts', REPO), join(dir, 'scripts'), { recursive: true });
    cpSync(new URL('manifest.template.yml', REPO), join(dir, 'manifest.template.yml'));
    cpSync(new URL('package.json', REPO), join(dir, 'package.json'));
    const script = join(dir, 'scripts', 'setup-manifest.mjs');
    const env = { PATH: process.env.PATH };

    assert.ok(!existsSync(join(dir, 'manifest.yml')), 'a fresh copy holds no generated manifest');
    const refused = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /real app id is required/);
    assert.ok(!existsSync(join(dir, 'manifest.yml')));

    const out = execFileSync(process.execPath, [script, '--app-id', ID], { env, encoding: 'utf8' });
    assert.match(out, /manifest\.yml written/);
    assert.match(out, /static\/app\/dist\/index\.html is missing/);
    const generated = readFileSync(join(dir, 'manifest.yml'), 'utf8');
    assert.ok(generated.includes(ID));
    assert.doesNotMatch(generated, /llm:|skill-replay-llm|model:/);
    assert.match(generated, /^  rovo:agent:/m);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Takeover exposes the read-only Rovo action and installation-scoped storage', () => {
  assert.match(TEMPLATE,/^  rovo:agent:/m);
  assert.match(TEMPLATE,/actionVerb: GET/);
  assert.match(TEMPLATE,/handler: index\.rovoCheck/);
  assert.match(TEMPLATE,/^    - storage:app$/m);
});

test('the rendered Takeover manifest passes the Forge schema offline', async () => {
  const {validate} = await import('@forge/manifest');
  const dir = mkdtempSync(join(tmpdir(), 'takeover-schema-'));
  const path = join(dir, 'manifest.yml');
  try {
    const {writeFileSync, mkdirSync} = await import('node:fs');
    cpSync(new URL('src/', REPO), join(dir, 'src'), {recursive:true});
    mkdirSync(join(dir,'static/app/dist'), {recursive:true});
    cpSync(new URL('static/app/index.html', REPO), join(dir,'static/app/dist/index.html'));
    const {GRAPH_SCOPES} = await import('../src/graph.mjs');
    for (const template of [TEMPLATE, takeoverTemplate(TEMPLATE)]) {
      for (const scopes of [[], GRAPH_SCOPES]) {
        const rendered = renderManifest(template, ID, scopes);
        assert.equal(rendered.includes('read:graph:'), scopes.length > 0);
        writeFileSync(path, rendered);
        const result = await validate(false, path);
        assert.ok(result.success, JSON.stringify(result.errors));
      }
    }
  } finally { rmSync(dir, {recursive:true,force:true}); }
});

test('offline registration preparation omits the app id and LLM and never overwrites a manifest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'takeover-register-'));
  try {
    cpSync(new URL('scripts', REPO), join(dir,'scripts'), {recursive:true});
    cpSync(new URL('manifest.template.yml', REPO), join(dir,'manifest.template.yml'));
    const args = [join(dir,'scripts/setup-manifest.mjs'), '--prepare-registration'];
    const run = () => spawnSync(process.execPath, args, {encoding:'utf8', env:{PATH:process.env.PATH}});
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const path = join(dir,'manifest.yml');
    const text = readFileSync(path, 'utf8');
    assert.match(text, /jira:projectPage:/);
    assert.match(text, /nodejs24.x/);
    assert.doesNotMatch(text, /__FORGE_APP_ID__|^  id:|^  llm:/m);
    assert.equal(run().status, 1);
    assert.equal(readFileSync(path,'utf8'), text);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
