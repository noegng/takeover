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

test('every screenshot says whether it is real Jira from an earlier version or a local simulation, and none passes a double for Jira', () => {
  assert.ok(figures.length >= 2);
  let real = 0;
  let simulated = 0;
  for (const figure of figures) {
    const img = /<img [^>]+>/.exec(figure)?.[0] ?? '';
    for (const attribute of [/ alt="[^"]{20,}"/, / width="\d+"/, / height="\d+"/]) assert.match(img, attribute);
    const label = /class="shot-label[^"]*">([^<]+)</.exec(figure)?.[1] ?? '';
    if (/^Real Jira Cloud · earlier version$/.test(label)) real += 1;
    else if (/^Simulation · not Jira$/.test(label)) {
      simulated += 1;
      assert.match(figure, /simulated Jira/);
    } else assert.fail(`unlabelled screenshot: ${label}`);
  }
  assert.ok(real >= 1 && simulated >= 1);
});

test('the gallery leads back to the demo', () => {
  assert.match(html, /<a href="\.\/">[^<]*demo/i);
});
