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

const older = Array.from({ length: 14 }, (_, i) => `v4-${String(i + 1).padStart(2, '0')}`);
const exported = ['v8-01', 'v8-02', 'v8-03'];
const names = [...exported, ...older.slice(0, 9), 'v7-01', 'v7-02', 'v7-03', 'v7-04', 'v7-05', ...older.slice(9)];
const shotPattern = /<a class="shot" href="\.\/jira\/(v[478]-\d\d)\.png"><img src="\.\/jira\/\1\.png"/;

test('the gallery opens on the 3 V8 export screenshots, then the 19 validated V4 and V7 ones in order, and nothing else', () => {
  assert.deepEqual(figures.map((figure) => shotPattern.exec(figure)?.[1]), names);
  assert.doesNotMatch(html, /\.\/jira\/(?!v[478]-\d\d\.png)/, 'no archived screenshot is shown any more');
});

test('each screenshot declares the pixel size of its file, so the copies stay untouched in shape', () => {
  for (const [index, figure] of figures.entries()) {
    const img = /<img [^>]+>/.exec(figure)?.[0] ?? '';
    const file = readFileSync(new URL(`../public/jira/${names[index]}.png`, page));
    assert.equal(file.subarray(1, 4).toString(), 'PNG');
    assert.equal(file.readUInt32BE(16), Number(/ width="(\d+)"/.exec(img)?.[1]), `${names[index]} width`);
    assert.equal(file.readUInt32BE(20), Number(/ height="(\d+)"/.exec(img)?.[1]), `${names[index]} height`);
    assert.match(img, / alt="[^"]{20,}"/);
  }
});

// Three families: real Jira (V8 roles, one account, two accounts, production), simulation inside Jira, public demo. Each label says which.
const kinds = [
  { family: /^Real Jira Cloud · development site · (administrator|member)$/, count: 3 },
  { family: /^Real Jira Cloud · development site · one account$/, count: 9 },
  { family: /^Real Jira Cloud · development site · two accounts$/, count: 5 },
  { family: /^Real Jira Cloud · production site · one account$/, count: 1 },
  { family: /^Simulation in Jira · (fictitious tickets|recorded answers)$/, count: 2 },
  { family: /^Public demo · not Jira$/, count: 2 },
];
const labelOf = (figure: string) => /class="shot-label[^"]*">([^<]+)</.exec(figure)?.[1] ?? '';

test('every screenshot says whether it is real Jira, a simulation inside Jira or the public demo', () => {
  for (const { family, count } of kinds) assert.equal(figures.filter((figure) => family.test(labelOf(figure))).length, count, String(family));
  assert.equal(figures.length, 22);
  // 1-3 V8 export, 4-12 development, 13-17 sharing, 18 production, 19-20 simulation, 21-22 public.
  const order = figures.map((figure) => kinds.findIndex(({ family }) => family.test(labelOf(figure))));
  assert.deepEqual(order, [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 4, 4, 5, 5]);
});

test('simulations and the public demo say what they are made of, and never claim to be Jira data', () => {
  const [sample, recorded, demoImpact, demoGallery] = figures.slice(18);
  assert.match(sample ?? '', /fictitious[\s\S]*memory|memory[\s\S]*fictitious/);
  assert.match(sample ?? '', /alt="Sample mode/);
  assert.match(recorded ?? '', /Recorded replay[\s\S]*no model/);
  assert.match(demoImpact ?? '', /Public demo, not Jira/);
  assert.match(demoGallery ?? '', /phone width[\s\S]*not a phone/);
});

test('captions stay concise: one short paragraph per screenshot', () => {
  for (const figure of figures) {
    const caption = /<figcaption>([\s\S]*?)<\/figcaption>/.exec(figure)?.[1] ?? '';
    const paragraphs = [...caption.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => (m[1] ?? '').replace(/<[^>]+>|&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
    assert.equal(paragraphs.length, 1, figure.slice(0, 80));
    assert.ok((paragraphs[0] ?? '').length <= 230, `too long (${paragraphs[0]?.length}): ${paragraphs[0]}`);
  }
});

// Sections in page order, each with its heading and figures.
const sections = html.split('<h2>').slice(1).map((part) => ({
  heading: part.slice(0, part.indexOf('</h2>')),
  labels: [...part.matchAll(/class="shot-label[^"]*">([^<]+)</g)].map((m) => m[1] ?? ''),
}));

test('real Jira, simulations and the public demo stay in their own sections, in that order', () => {
  assert.deepEqual(sections.map(({ labels }) => labels.length), [3, 9, 5, 1, 2, 2]);
  for (const [index, { heading, labels }] of sections.entries()) {
    const family = kinds[index]?.family;
    assert.ok(family && labels.every((label) => family.test(label)), heading);
  }
  assert.match(sections[0]?.heading ?? '', /real Jira.*development.*export/i);
  assert.match(sections[1]?.heading ?? '', /real Jira.*development.*one account/i);
  assert.match(sections[4]?.heading ?? '', /simulation/i);
  assert.match(sections[5]?.heading ?? '', /public demo.*not Jira/i);
});

test('the page separates the earlier walkthrough from the sequential two-account check', () => {
  assert.match(html, /b302f21/);
  assert.doesNotMatch(html, /e10ed9c|predate/);
  assert.match(html, /one account/i);
  assert.match(html, /4eb3699/);
  assert.match(html, /two accounts took turns in one browser/i);
  assert.match(html, /SHOP-5[\s\S]*SHOP-4[\s\S]*after the pause/i);
});

test('the page opens on the V8 export: its commit and date, the member without export, and a CI run that stayed local', () => {
  const lead = /<p class="lead">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '';
  assert.match(lead, /href="#export"/);
  assert.match(lead, /9822a23[\s\S]*14 December 2026/);
  const main = html.slice(html.indexOf('<main'));
  assert.ok(main.indexOf('<section id="export">') < main.indexOf('<h2>Real Jira, development site, one account'), 'V8 comes before V4');
  const section = /<section id="export">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  assert.match(section, /ticket keys and expected components/);
  assert.match(section, /retry[\s\S]*transaction/);
  assert.match(section, /not on GitHub Actions/);
  assert.match(section, /member[\s\S]*no export button/i);
  assert.match(section, /six tickets kept their components and update timestamps/i);
  assert.match(figures[1] ?? '', /class="shot-label">Real Jira Cloud · development site · member</);
  assert.doesNotMatch(figures[0] ?? '', /loading="lazy"/, 'the first screenshot loads at once');
});

test('the gallery shows no personal data: no e-mail, no site address, only the Takeover pseudonym', () => {
  const text = html.replace(/<style[\s\S]*?<\/style>/, '');
  assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.-]+|mailto:|atlassian\.net|noegng|gmail/i);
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
  assert.equal(shots.length, names.length);
  for (const [, href, src] of shots) assert.equal(href, src, 'the fallback link opens the image itself');
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const dialog = /<dialog [^>]*>[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? '';
  assert.ok(dialog && !main.includes('<dialog'), 'the viewer sits outside main, so main keeps its gallery images');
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
  assert.equal(wrap(0, -1, names.length), names.length - 1);
  assert.equal(wrap(names.length - 1, 1, names.length), 0);
  assert.equal(wrap(3, 1, 17), 4);
  // Fitted 390 px wide, natural 1344 px: a tap at x=195 (the middle) centres the zoomed view on the same point.
  assert.deepEqual(zoomScroll({ x: 195, y: 130 }, { width: 390, height: 260 }, { width: 1344, height: 896 }, { width: 390, height: 700 }), { left: 477, top: 98 });
  // Clamped at the top-left corner.
  assert.deepEqual(zoomScroll({ x: 0, y: 0 }, { width: 390, height: 260 }, { width: 1344, height: 896 }, { width: 390, height: 700 }), { left: 0, top: 0 });
});

test('dragging a zoomed screenshot with the mouse scrolls the opposite way, and a small movement stays a click', async () => {
  const { dragScroll, isDrag } = await import(scriptUrl.href);
  // Pulling the image 30 px left and 10 px up moves the view 30 px right and 10 px down.
  assert.deepEqual(dragScroll({ x: 200, y: 100 }, { x: 170, y: 90 }, { left: 40, top: 5 }), { left: 70, top: 15 });
  assert.deepEqual(dragScroll({ x: 200, y: 100 }, { x: 230, y: 100 }, { left: 40, top: 5 }), { left: 10, top: 5 });
  assert.equal(isDrag({ x: 200, y: 100 }, { x: 202, y: 101 }), false);
  assert.equal(isDrag({ x: 200, y: 100 }, { x: 200, y: 108 }), true);
});
