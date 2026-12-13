import { checkShopFlow } from './shop-flow.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  assert.equal(await page.$eval('.brand', el => el.getAttribute('aria-label')), 'Kafka demo home');
  await page.click('.welcome-start a');
  await page.waitForSelector('.swipe-card');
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
    ['./jira.html', () => document.querySelectorAll('main img').length === 17 && [...document.images].every(img => img.complete && img.naturalWidth > 0)],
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
    await page.click(`.project-proof a[href="${href}"]`);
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
async function checkGuidedChoices(page) {
  await page.waitForSelector('.loop-guide-go');
  assert.equal(await page.$eval('.brand', el => el.hash), '#project');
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
  for (const [term, verdict] of [['retry', 'Approval is blocked'], ['transaction', 'Ready for a decision']]) {
    const next = '#lp-check [data-act="guide-next"]';
    assert.equal(await page.$eval(next, el => el.innerText), `Next: measure “${term}”`);
    await page.click(next);
    await page.waitForFunction(text => document.querySelector('#lp-verdict')?.innerText.includes(text), {}, verdict);
    assert.equal(await page.$('.loop-history li'), null);
  }
  assert.match(await page.$eval('[data-region="loop"]', el => el.innerText), /Their titles share “transaction”/);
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
  await tab.click('a.shot');
  await tab.waitForSelector('#viewer[open]');
  await tab.click('#viewer [data-act="zoom"]');
  assert.ok(await tab.$eval('.viewer-pane', el => el.scrollWidth > el.clientWidth));
  await tab.click('#viewer [data-act="next"]');
  assert.match(await tab.$eval('#viewer-count', el => el.textContent), /2 of 17/);
  await tab.keyboard.press('Escape');
  await tab.waitForFunction(() => !document.querySelector('#viewer').open &&
    document.activeElement === document.querySelectorAll('a.shot')[1]);
}

async function checkProtection(tab) {
  const verdicts = () => tab.$$eval('[data-outcome] .state', nodes => nodes.map(el => el.innerText));
  await tab.click('input[value="KAFKA-21298"]');
  assert.deepEqual(await verdicts(), ['Allowed with a reason', 'Allowed with a reason']);
  await tab.click('input[value="KAFKA-21244"]');
  for (const verdict of await verdicts()) assert.match(verdict, /Blocked by KAFKA-21244/);
  assert.match(await tab.$eval('[data-outcome] [data-version="C"]', el => el.innerText), /Detected 1 of 4/);
}
