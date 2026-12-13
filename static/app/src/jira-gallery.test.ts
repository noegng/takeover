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

// Mobile viewer: a native dialog driven by one local script; without JavaScript each link still opens the full image.
const scriptUrl = new URL('../public/jira-gallery.js', import.meta.url);

test('a local script turns each screenshot link into an accessible full-size viewer, and the links still work without it', () => {
  assert.match(html, /<script src="\.\/jira-gallery\.js" type="module"><\/script>/);
  assert.doesNotMatch(html, /\son[a-z]+="/, 'no inline event handlers');
  const shots = [...html.matchAll(/<a class="shot" href="(\.\/jira\/[^"]+)"><img src="([^"]+)"/g)];
  assert.equal(shots.length, 17);
  for (const [, href, src] of shots) assert.equal(href, src, 'the fallback link opens the image itself');
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const dialog = /<dialog [^>]*>[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? '';
  assert.ok(dialog && !main.includes('<dialog'), 'the viewer sits outside main, so main keeps its 17 images');
  assert.match(dialog, /^<dialog id="viewer" aria-labelledby="viewer-title"/);
  assert.doesNotMatch(dialog, /<img/, 'the viewer image is created on open, so no empty image lingers');
  for (const [act, name] of [['prev', /Previous/], ['next', /Next/], ['zoom', /Zoom/], ['close', /Close/]] as const) {
    const button = new RegExp(`<button type="button" data-act="${act}"[^>]*>([^<]+)</button>`).exec(dialog);
    assert.ok(button, `${act} button`);
    assert.match(button[1] ?? '', name);
  }
  assert.match(dialog, /id="viewer-title"/);
  assert.match(dialog, /id="viewer-count" aria-live="polite"/);
  assert.match(dialog, /<div class="viewer-pane" tabindex="0"/, 'the pane can take focus and scroll with the keyboard');
  assert.match(html, /\.viewer-pane\{[^}]*overflow:auto/);
  assert.match(html, /touch-action:pan-x pan-y pinch-zoom/);
});

test('the viewer script stays local and its pure helpers wrap, zoom and keep the tapped point in view', async () => {
  assert.ok(existsSync(scriptUrl));
  const source = readFileSync(scriptUrl, 'utf8');
  assert.doesNotMatch(source, /https?:\/\/|fetch\(|import\s|XMLHttpRequest|innerHTML/);
  const { wrap, zoomScroll } = await import(scriptUrl.href);
  assert.equal(wrap(0, -1, 17), 16);
  assert.equal(wrap(16, 1, 17), 0);
  assert.equal(wrap(3, 1, 17), 4);
  // Fitted 390 px wide, natural 1344 px: a tap at x=195 (the middle) centres the zoomed view on the same point.
  assert.deepEqual(zoomScroll({ x: 195, y: 130 }, { width: 390, height: 260 }, { width: 1344, height: 896 }, { width: 390, height: 700 }), { left: 477, top: 98 });
  // Clamped at the top-left corner.
  assert.deepEqual(zoomScroll({ x: 0, y: 0 }, { width: 390, height: 260 }, { width: 1344, height: 896 }, { width: 390, height: 700 }), { left: 0, top: 0 });
});
