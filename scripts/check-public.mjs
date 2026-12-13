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
  await checkShopFlow(page);
  await checkProofTabs(browser, page);
  await page.setViewport({ width: 390, height: 844 });
  await page.reload();
  await page.waitForSelector('[data-key="SHOP-1"]');
  assert.equal(await page.$$eval('[data-act="loop-keep"]', list => list.length), 6);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await checkShopFlow(page);
  await page.click('a.project-switch');
  await page.waitForSelector('.welcome');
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
    ['./jira.html', () => document.querySelectorAll('main img').length === 3 && [...document.images].every(img => img.complete && img.naturalWidth > 0)],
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
    // The last gallery image loads lazily on some versions of Chrome.
    if (href === './jira.html') await tab.evaluate(() => document.querySelector('main img[loading="lazy"]')?.scrollIntoView());
    await tab.waitForFunction(ready);
    assert.equal(await tab.evaluate(() => window.opener), null);
    await tab.close();
  }
  assert.equal(page.url(), at);
  assert.equal(await loop(), before);
}
