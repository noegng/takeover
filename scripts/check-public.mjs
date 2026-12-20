import { checkShopFlow } from './shop-flow.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const base = 'https://demo.invalid/takeover/';
const site = new URL('../dist/public/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', jpg: 'image/jpeg', png: 'image/png' };
const errors = [];
// Serve every page, popups included, from dist/public; anything else is aborted and reported.
async function serve(page) {
  page.on('pageerror', error => errors.push(String(error)));
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const path = request.url().split('#')[0].slice(base.length) || 'index.html';
    const file = new URL(path, site);
    if (request.url().startsWith(base) && file.href.startsWith(site.href) && request.method() === 'GET') {
      const body = await readFile(file).catch(() => null);
      if (body) return request.respond({ body, contentType: types[path.split('.').pop()] });
    }
    errors.push(request.url());
    await request.abort();
  });
}
// No host resolves, so a request that slips past interception (a popup's first one) cannot leave the machine.
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
try {
  const page = await browser.newPage();
  await serve(page);
  page.setDefaultTimeout(4000);
  for (const [width, height] of [[1280, 800], [1366, 768], [1920, 1080]]) {
    await page.setViewport({ width, height });
    await page.goto(base);
    await checkReplay(page);
  }
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(base);
  await checkGuidedChoices(page);
  await checkShopFlow(page);
  await checkProofTabs(browser, page);
  await page.setViewport({ width: 390, height: 844 });
  await page.reload();
  await page.waitForSelector('[data-key="SHOP-1"]');
  assert.equal(await page.$$eval('[data-act="loop-keep"]', list => list.length), 6);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await checkGuidedChoices(page);
  await checkShopFlow(page);
  await page.click('a.project-switch');
  await page.waitForSelector('.welcome');
  await page.click('a.project-switch[href="#project"]');
  await page.waitForSelector('.loop-guide-step.is-current');
  assert.match(await page.$eval('.loop-guide-step.is-current', el => el.textContent), /transaction/);
  assert.equal(await page.$eval('#lp-term', el => el.value), 'transaction');
  assert.equal(await page.$('[data-act="route-pause"]'), null, 'returning must not reactivate the rule');
  await page.click('[data-term="retry"]');
  await page.click('#lp-measure');
  await page.waitForSelector('#lp-reject');
  await page.type('#lp-decision-reason', 'Protect receipt emails.');
  await page.click('#lp-reject');
  await page.waitForSelector('.loop-rejected');
  await page.focus('#lp-term');
  await page.keyboard.type('x');
  assert.equal(await page.$('.loop-rejected'), null, 'the rejection applies only to the exact draft');
  await page.keyboard.press('Backspace');
  await page.waitForSelector('.loop-rejected');
  await page.click('a.project-switch');
  await page.waitForSelector('.welcome');
  assert.equal(await page.$eval('.brand', el => el.getAttribute('aria-label')), 'Kafka demo home');
  const home = await page.$eval('.welcome-copy', el => el.innerText);
  assert.match(home, /Version B adds one line to Version A.*breaks KAFKA-21244/);
  assert.doesNotMatch(home, /Skill [ABC]/);
  assert.equal(await page.$eval('.welcome-bridge a', el => el.hash), '#project');
  const current = 'nav[aria-label="Kafka demo"] [aria-current="page"]';
  assert.deepEqual(await page.$$eval(current, links => links.map(el => el.hash)), ['#home']);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('.welcome-start a');
  await page.waitForSelector('.swipe-card');
  const progress = await page.$eval('.coach-head .coach-why', el => el.innerText);
  assert.match(progress, /5 disagreements in this session.*7 more after it/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('Static SHOP replay passed, including proof tabs that keep the decisions, reset, mobile and isolated asset requests.');
} finally {
  await browser.close();
}

// The two proof links open isolated tabs; closing them leaves the review and its decisions as they were.
async function checkProofTabs(browser, page) {
  const loop = () => page.$eval('[data-region="loop"]', el => el.innerText);
  const [before, at] = [await loop(), page.url()];
  assert.match(before, /Approved.*transaction.*Payments/s);
  for (const [href, ready] of [
    ['./jira.html', () => document.querySelector('#export img') && [...document.images].every(img => img.complete && img.naturalWidth > 0)],
    ['./impact.html', () => document.querySelectorAll('.figure .num').length === 3],
  ]) {
    const opened = new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error(href + ' did not open a new tab')), 4000).unref();
      browser.on('targetcreated', function onTab(target) {
        if (target.type() !== 'page') return;
        browser.off('targetcreated', onTab);
        const url = target.url();
        target.page().then(async tab => (await serve(tab), { tab, url })).then(resolve, reject);
      });
    });
    await page.click(`a.project-proof[href="${href}"]`);
    const { tab, url } = await opened;
    assert.equal(url, new URL(href, base).href);
    // Puppeteer attaches interception after the popup's first request: load it again, served from dist/public.
    await tab.goto(url);
    // Gallery images below the first load lazily: bring each into view so every one must load.
    if (href === './jira.html') await tab.evaluate(async () => {
      for (const img of document.querySelectorAll('main img[loading="lazy"]')) {
        img.scrollIntoView();
        await new Promise(requestAnimationFrame);
      }
    });
    await tab.waitForFunction(ready);
    assert.equal(await tab.evaluate(() => window.opener), null);
    for (const width of [1440, 390, 320]) {
      await tab.setViewport({ width, height: 844 });
      await tab.evaluate(() => document.fonts.ready.then(() => true));
      if (href === './impact.html') {
        if (width < 640) {
          const linksFit = await tab.$$eval('.contents a', links => links.length === 5 && links.every(link =>
            link.getBoundingClientRect().height >= 48 && link.scrollWidth <= link.clientWidth));
          assert.ok(linksFit, 'replay contents links must fit and be at least 48px tall at ' + width);
        }
        const fits = await tab.$$eval('#regressions tbody tr', rows => rows.length === 7 && rows.every(row => {
          const bottom = row.getBoundingClientRect().bottom;
          return [...row.querySelectorAll('th, td')].every(cell => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getBoundingClientRect().bottom <= bottom + 1;
          });
        }));
        assert.ok(fits, 'Kafka ticket text must stay inside its row at ' + width);
      }
      assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), href + ' overflows at ' + width);
    }
    if (href === './jira.html') await checkViewer(tab);
    else await checkProtection(tab);
    await tab.close();
  }
  assert.equal(page.url(), at);
  assert.equal(await loop(), before);
}

// Exercise both walkthrough entry points before the independent manual review.
async function checkReplay(page) {
  await page.waitForSelector('.loop-guide-go');
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const { width, height } = page.viewport();
  assert.equal(await page.$eval('a.project-switch', el => el.hash), '#home');
  for (const selector of ['a.project-switch', '#pj-qwen-inspect', '.loop-guide-go']) {
    const bottom = await page.$eval(selector, el => el.getBoundingClientRect().bottom);
    assert.ok(bottom > 0 && bottom <= height, selector + ' ends at ' + bottom + ' on ' + width + 'px');
  }
  assert.equal(await page.$eval('.brand', el => el.hash), '#project');
  if (width >= 1280) {
    const centers = await page.$$eval('.brand, .project-nav a', links => links.map(link => {
      const box = link.getBoundingClientRect();
      return box.y + box.height / 2;
    }));
    assert.equal(centers.length, 4);
    assert.ok(Math.max(...centers) - Math.min(...centers) < 3, 'Desktop navigation should occupy one row');
  }
  const inspect = '#pj-qwen-inspect';
  const selected = '[data-act="qwen-ticket"][aria-pressed="true"]';
  await page.focus(inspect);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.qr-board');
  assert.equal(await page.$$eval('.qr-list button', rows => rows.length), 5);
  assert.equal(await page.$eval(selected, el => el.dataset.key), 'SHOP-6');
  assert.equal(await page.$eval('.qr-wrong', el => el.textContent), 'Checkout');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await page.$$eval('.qr-list .qr-fail', els => els.map(el => el.textContent)), ['Failed']);
  assert.match(await page.$eval('.qr-edit', el => el.innerText), /Prompt B adds/);
  await page.click('[data-act="qwen-prompt"][data-key="C"]');
  assert.match(await page.$eval('.qr-edit', el => el.innerText), /Prompt C adds[\s\S]*stays with Notifications/);
  assert.equal(await page.$('.qr-detail details[open]'), null);
  if (width >= 961) {
    const heights = [];
    const routingTops = [];
    for (const key of ['SHOP-6', 'SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-5']) {
      await page.click(`.qr-list [data-key="${key}"]`);
      const box = await page.evaluate(() => ({
        board: document.querySelector('.qr-board').getBoundingClientRect().height,
        routing: document.querySelector('.qr-routing').getBoundingClientRect().top,
      }));
      heights.push(box.board);
      routingTops.push(box.routing);
    }
    assert.ok(Math.max(...heights) - Math.min(...heights) < 2, `qr-board height shifts across tickets at ${width}px: ${heights.join(', ')}`);
    assert.ok(Math.max(...routingTops) - Math.min(...routingTops) < 2, `qr-routing shifts vertically across tickets at ${width}px: ${routingTops.join(', ')}`);
  }
  await page.click('.qr-list [data-key="SHOP-1"]');
  assert.equal(await page.$eval(selected, el => el.dataset.key), 'SHOP-1');
  assert.equal(await page.$('.qr-wrong'), null);
  await page.focus('.qr-detail summary');
  await page.keyboard.press('Enter');
  assert.match(await page.$eval('.qr-detail details[open]', el => el.innerText), /Prompt A predicted Notifications for SHOP-1/);
  await page.click('[data-act="qwen-back"]');
  assert.ok(await page.$eval(inspect, el => document.activeElement === el));
  assert.equal(await page.$eval('.qr-switch [aria-pressed="true"]', el => el.dataset.key), 'C');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(selected, el => el.dataset.key), 'SHOP-6');
  await page.click('[data-act="qwen-back"]');
}

async function checkGuidedChoices(page) {
  await checkReplay(page);
  await page.click('.loop-guide-go');
  await page.click('#lp-save');
  for (const key of ['SHOP-2', 'SHOP-3']) {
    const next = '#lp-check [data-act="guide-next"]';
    await page.waitForSelector(next);
    await page.click(next);
    const form = await page.waitForSelector(`[aria-label="Shared test for ${key}"]`);
    const selected = await form.$('[name="loop-team"]:checked');
    assert.ok(selected, key + ' should have a suggested component');
    assert.equal(await selected.evaluate(el => el.value), 'Payments');
    assert.equal(await selected.evaluate(el => el === document.activeElement), true);
    assert.match(await form.$eval('#lp-reason', el => el.value), /Payments/);
    if (key === 'SHOP-3') await page.click('[data-act="loop-reason"]');
    await page.click('#lp-save');
  }
  await page.waitForFunction(() => document.querySelector('.loop-guide-step.is-current')?.innerText.includes('retry'));
  assert.match(await page.$eval('.loop-rule', el => el.innerText), /Shared tests for SHOP-2, SHOP-3 specify Payments instead of Checkout/);
  assert.match(await page.$eval('.route-active', el => el.innerText), /Anyone in the project can measure a rule/);
  await checkExport(page);
  for (const [term, verdict] of [['retry', 'Approval is blocked'], ['transaction', 'Ready for a decision']]) {
    const next = '#lp-check [data-act="guide-next"]';
    assert.equal(await page.$eval(next, el => el.innerText), `Next: measure “${term}”`);
    await page.click(next);
    await page.waitForFunction(text => document.querySelector('#lp-verdict')?.innerText.includes(text), {}, verdict);
    assert.equal(await page.$('.loop-history li'), null);
  }
  assert.match(await page.$eval('[data-region="loop"]', el => el.innerText), /Their titles share “transaction”/);
  assert.equal(await page.$('.loop-check.is-saved'), null, 'the ticket confirmation retires after measurement');
  const approveNext = '#lp-check [data-act="guide-next"]';
  assert.equal(await page.$eval(approveNext, el => el.innerText), 'Next: approve “transaction”');
  await page.focus('.loop-guide-go');
  await page.keyboard.down('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'lp-approve');
  await page.keyboard.down('Enter'); // Holding the shortcut must not approve after focus moves.
  await page.keyboard.up('Enter');
  assert.equal(await page.$('.loop-history li'), null, 'Show me must never approve a rule');
  await page.click(approveNext);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'lp-approve');
  assert.equal(await page.$('.loop-history li'), null, 'Next must never approve a rule');
  await page.type('#lp-decision-reason', 'Keeps receipt emails with Notifications.');
  await page.click('#lp-approve');
  await page.waitForSelector('.loop-history li');
  await page.click('.loop-guide-go');
  assert.match(await page.$eval('#route-title', el => el.value), /transaction/i);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#route-result')?.innerText.includes('Payments'));
  await page.reload();
}

async function checkViewer(tab) {
  const total = await tab.$$eval('main a.shot', shots => shots.length);
  const added = await tab.$$eval('#export a.shot', shots => shots.length);
  assert.ok(added > 0, 'V8 shows the real export');
  assert.equal(total, 19 + added, 'keep the V4 and V7 evidence alongside the export');
  await tab.click('a.shot');
  await tab.waitForSelector('#viewer[open]');
  // Zoomed in, the image follows a mouse drag (N4); a plain click still zooms back out.
  await tab.click('#viewer [data-act="zoom"]');
  assert.ok(await tab.$eval('.viewer-pane', el => el.scrollWidth > el.clientWidth));
  const pane = await tab.$eval('.viewer-pane', el => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; });
  const [from, to] = [{ x: pane.x + pane.width * 0.7, y: pane.y + pane.height * 0.5 }, { x: pane.x + pane.width * 0.3, y: pane.y + pane.height * 0.4 }];
  const offset = () => tab.$eval('.viewer-pane', el => [el.scrollLeft, el.scrollTop]);
  const [left, top] = await offset();
  await tab.mouse.move(from.x, from.y);
  await tab.mouse.down();
  await tab.mouse.move(to.x, to.y, { steps: 6 });
  await tab.mouse.up();
  const [movedLeft, movedTop] = await offset();
  assert.ok(movedLeft > left, 'dragging left scrolls the zoomed image right');
  assert.ok(movedTop >= top);
  assert.ok(await tab.$eval('#viewer', el => el.classList.contains('is-zoomed')), 'a drag does not zoom back out');
  await tab.mouse.click(to.x, to.y);
  await tab.waitForFunction(() => !document.querySelector('#viewer').classList.contains('is-zoomed'));
  await tab.click('#viewer [data-act="zoom"]');
  await tab.click('#viewer [data-act="next"]');
  assert.match(await tab.$eval('#viewer-count', el => el.textContent), new RegExp(`2 of ${total}$`));
  // Closing after browsing returns to the last screenshot shown, not the one opened (N3).
  for (let step = 0; step < 3; step++) await tab.click('#viewer [data-act="next"]');
  await tab.keyboard.press('Escape');
  await tab.waitForFunction(() => !document.querySelector('#viewer').open &&
    document.activeElement === document.querySelectorAll('a.shot')[4]);
  // Browsers restore the scroll position after history.back(); wait for that, then look again.
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(await tab.evaluate(() => {
    const { top, bottom } = document.querySelectorAll('a.shot')[4].getBoundingClientRect();
    return top < innerHeight && bottom > 0;
  }), 'the fifth screenshot is on screen after closing');
}

async function checkProtection(tab) {
  await tab.focus('#verdict summary');
  await tab.keyboard.press('Enter');
  assert.ok(await tab.$('#verdict details[open]'));
  await tab.keyboard.press('Space');
  assert.equal(await tab.$('#verdict details[open]'), null);
  const replay = await tab.$eval('#regressions', el => el.innerText);
  for (const key of ['KAFKA-21244', 'KAFKA-20843', 'KAFKA-20875', 'KAFKA-20876']) {
    assert.ok(replay.includes(key), key + ' visible before selecting tests');
  }
  const verdicts = () => tab.$$eval('[data-outcome] .state', nodes => nodes.map(el => el.innerText));
  await tab.click('input[value="KAFKA-21298"]');
  assert.deepEqual(await verdicts(), ['Allowed with a reason', 'Allowed with a reason']);
  await tab.click('input[value="KAFKA-21244"]');
  for (const verdict of await verdicts()) assert.match(verdict, /Blocked by KAFKA-21244/);
  assert.match(await tab.$eval('[data-outcome] [data-version="C"]', el => el.innerText), /Detected 1 of 4/);
}

// Pass the actual browser download to CI. Neither the command nor the export sees a live Jira site.
async function checkExport(page) {
  const dir = await mkdtemp(join(tmpdir(), 'takeover-ci-'));
  const client = await page.createCDPSession();
  try {
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
    const downloaded = new Promise((resolve, reject) => {
      setTimeout(() => reject(Error('Missing CI download')), 5000).unref();
      client.on('Browser.downloadProgress', ({ state }) => {
        if (state === 'completed') resolve();
      });
    });
    await page.click('#pj-export');
    await downloaded;
    const file = join(dir, 'takeover-tests.json');
    const json = await readFile(file, 'utf8');
    assert.equal(await page.$eval('#pj-export-json', el => el.value), json);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'pj-export-msg');
    const fixtures = 'examples/routing/shared/';
    assert.deepEqual(JSON.parse(json), JSON.parse(await readFile(fixtures + 'takeover-tests.json', 'utf8')));
    for (const [rule, status] of [['retry', 1], ['transaction', 0]]) {
      const args = ['scripts/check-routing.mjs', '--shared', file, fixtures + 'active.json', fixtures + rule + '.json'];
      const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
      assert.equal(result.status, status, result.stderr || result.stdout);
    }
    await page.click('[data-act="export-close"]');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'pj-export');
  } finally {
    await client.detach();
    await rm(dir, { recursive: true, force: true });
  }
}
