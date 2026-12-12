import assert from 'node:assert/strict';

// Exercise the same three decisions and two verdicts in both demo entry points.
export async function checkShopFlow(page) {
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
  await page.type('#lp-decision-reason', 'Keeps receipt emails with Notifications.');
  await page.click('#lp-approve');
  await page.waitForSelector('.loop-history li');
  assert.match(await page.$eval('.loop-history', el => el.innerText), /Approved.*transaction.*Payments/s);
}
