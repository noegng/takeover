import assert from 'node:assert/strict';

// Exercise the same three decisions and two verdicts in both demo entry points.
export async function checkShopFlow(page, capture) {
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
    if (blocked) {
      // Measure should reveal the verdict before the reviewer scrolls or types.
      await page.waitForFunction(() => {
        const verdict = document.querySelector('#lp-report .loop-blockers strong');
        if (!verdict) return false;
        const { top, bottom } = verdict.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      }, { timeout: 1500 });
      if (capture) await capture(page, 'shop-blocked');
    }
    assert.match(await page.$eval('#lp-report', el => el.innerText), /fixes 2/i);
  }
  await page.type('#lp-decision-reason', 'Keeps receipt emails with Notifications.');
  await page.click('#lp-approve');
  await page.waitForSelector('.loop-history li');
  assert.match(await page.$eval('.loop-history', el => el.innerText), /Approved.*transaction.*Payments/s);

  await page.click('[data-act="route-try"]');
  await page.waitForFunction(() => document.activeElement?.id === 'route-title');
  await page.type('#route-title', 'Transaction failed');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#route-result')?.innerText.includes('Payments'));
  assert.match(await page.$eval('#route-result', el => el.innerText), /approved rule.*transaction/is);
  if (capture) {
    await capture(page, 'routing-advice', '#route-result');
    await page.setViewport({ width: 390, height: 844 });
    await capture(page, 'routing-advice-mobile', '#route-result');
    await page.setViewport({ width: 1440, height: 900 });
  }

  // SHOP-4 matches the rule but has no test of its own.
  await page.type('#pj-key', 'SHOP-4');
  await page.click('#pj-inspect');
  await page.waitForSelector('[data-act="suggest-ticket"]');
  await page.click('[data-act="suggest-ticket"]');
  await page.waitForFunction(() => document.querySelector('#pj-advice')?.innerText.includes('Payments'));
  await page.click('input[name="team"][value="Checkout"]');
  await page.click('#pj-check');
  await page.waitForSelector('.project-verdict.is-blocked');
  // Same rule as the rule verdict: the ticket verdict lands on screen, no scrolling needed.
  assert.ok(await page.$eval('.project-verdict.is-blocked', el => {
    const { top, bottom } = el.getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  }), 'ticket verdict must be visible at ' + page.viewport().width + 'px');
  assert.match(await page.$eval('#pj-msg', el => el.innerText), /approved rule.*transaction/i);

  await page.click('[data-act="route-pause"]');
  await page.click('[data-act="route-pause-confirm"]');
  await page.waitForSelector('#route-paused');
  assert.equal(await page.$('#lp-decision-done [data-act="route-try"]'), null, 'paused rule cannot still say Active now');
  assert.equal(await page.$('.project-verdict.is-blocked'), null, 'clear the old ticket verdict after pause');
  await page.click('[data-act="route-suggest"]');
  await page.waitForFunction(() => document.querySelector('#route-result')?.innerText.includes('No recommendation'));
  await page.click('[data-act="suggest-ticket"]');
  await page.waitForFunction(() => document.querySelector('#pj-advice')?.innerText.includes('No recommendation'));
  await page.click('[data-act="open"][data-key="SHOP-2"]');
  await page.waitForFunction(() => document.querySelector('#pj-key')?.value === 'SHOP-2' && document.querySelector('#pj-ticket-title'));
  await page.click('[data-act="suggest-ticket"]');
  await page.waitForFunction(() => document.querySelector('#pj-advice')?.innerText.includes('shared test'));
  assert.match(await page.$eval('#pj-advice', el => el.innerText), /Payments/);
}
