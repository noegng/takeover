import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// public/jira.html is copied as is into the public demo: the "See it in Jira" page.
const page = new URL('../public/jira.html', import.meta.url);
const html = readFileSync(page, 'utf8');
const figures = [...html.matchAll(/<figure[\s\S]*?<\/figure>/g)].map((m) => m[0]);

test('the Jira gallery loads only local files', () => {
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1] ?? "");
  assert.ok(urls.length > 0);
  for (const url of urls) {
    assert.doesNotMatch(url, /^(https?:)?\/\//, `${url} would be an external request`);
    if (url !== './' && !url.startsWith('#')) assert.ok(existsSync(new URL(url, page)), `${url} is missing`);
  }
});

test('every screenshot says whether it is real Jira, sample tickets inside Jira or a local simulation, and none passes a double for Jira', () => {
  assert.ok(figures.length >= 2);
  let real = 0;
  let simulated = 0;
  for (const figure of figures) {
    const img = /<img [^>]+>/.exec(figure)?.[0] ?? '';
    for (const attribute of [/ alt="[^"]{20,}"/, / width="\d+"/, / height="\d+"/]) assert.match(img, attribute);
    const label = /class="shot-label[^"]*">([^<]+)</.exec(figure)?.[1] ?? '';
    if (/^Real Jira Cloud · (deployed e10ed9c|earlier version)$/.test(label)) real += 1;
    else if (/^Sample tickets in Jira · fictitious$/.test(label)) {
      // The installed app's sample mode: real Jira page, fictitious tickets that never reach Jira or Forge storage.
      assert.match(figure, /fictitious/);
      assert.match(figure, /memory/);
      assert.match(img, / alt="Sample mode/);
    } else if (/^Simulation · not Jira$/.test(label)) {
      simulated += 1;
      assert.match(figure, /simulated Jira/);
    } else assert.fail(`unlabelled screenshot: ${label}`);
  }
  assert.ok(real >= 1 && simulated >= 1);
});

// Sections in page order, each with its heading and figures.
const sections = html.split('<h2>').slice(1).map((part) => ({
  heading: part.slice(0, part.indexOf('</h2>')),
  labels: [...part.matchAll(/class="shot-label[^"]*">([^<]+)</g)].map((m) => m[1] ?? ''),
}));

test('administrator actions are shown on real Jira data, from one account that was first a member', () => {
  const admin = figures.filter((figure) => /\.\/jira\/v3-admin-\d\d-[\w-]+\.jpg/.test(figure));
  assert.equal(admin.length, 9);
  for (const figure of admin) assert.match(figure, /class="shot-label">Real Jira Cloud · deployed e10ed9c</);
  assert.match(html, /one account[^.]*first a project member[^.]*then[^.]*administrator/i);
  assert.match(html, /no second account/i);
});

test('sample tickets and the archive stay in their own sections', () => {
  for (const { heading, labels } of sections) {
    if (labels.some((label) => label.startsWith('Sample'))) assert.ok(labels.every((label) => label.startsWith('Sample')), heading);
  }
  const archive = sections.at(-1);
  assert.match(archive?.heading ?? '', /archive/i);
  assert.ok(archive?.labels.every((label) => !label.includes('e10ed9c')));
});

test('the gallery leads back to the demo', () => {
  assert.match(html, /<a href="\.\/">[^<]*demo/i);
});
