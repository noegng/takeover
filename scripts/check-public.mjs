import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const base = 'https://demo.invalid/takeover/';
const site = new URL('../dist/public/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml' };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage();
  const errors = [];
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
  page.setDefaultTimeout(4000);
  await page.goto(base);
  await page.waitForSelector('[data-key="SHOP-1"]');
  assert.match(await page.evaluate(() => document.body.innerText), /Sample tickets/i);
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /read from Jira with your permissions/i);
  for (const n of [1, 2, 3]) {
    assert.equal(await page.$eval('.loop-row', row => row.dataset.key), 'SHOP-' + n);
    const action = n === 1 ? 'keep' : 'correct';
    await page.click('[data-act="loop-' + action + '"][data-key="SHOP-' + n + '"]');
    if (n !== 1) await page.click('label:has([name="loop-team"][value="Payments"])');
    await page.click('[data-act="loop-reason"]');
    await page.click('#lp-save');
    await page.waitForSelector('#lp-save', { hidden: true });
  }
  for (const term of ['retry', 'transaction']) {
    await page.click('[data-term="' + term + '"]');
    await page.click('#lp-measure');
    await page.waitForSelector('#lp-report');
    const blocked = await page.$eval('#lp-approve', el => el.getAttribute('aria-disabled') === 'true');
    assert.equal(blocked, term === 'retry');
    assert.match(await page.$eval('#lp-report', el => el.innerText), /fixes 2/i);
  }
  await page.setViewport({ width: 390, height: 844 });
  await page.reload();
  await page.waitForSelector('[data-key="SHOP-1"]');
  assert.equal(await page.$$eval('[data-act="loop-keep"]', list => list.length), 6);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('a.project-switch');
  await page.waitForSelector('.welcome');
  await page.click('.welcome-start a');
  await page.waitForSelector('.swipe-card');
  assert.deepEqual(errors, []);
  console.log('Static SHOP replay passed, including reset, mobile and isolated asset requests.');
} finally {
  await browser.close();
}
