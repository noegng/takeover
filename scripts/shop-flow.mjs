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
  const report = () => page.$eval('#lp-report', el => el.innerText);
  const blocked = () => page.$eval('#lp-approve', el => el.getAttribute('aria-disabled') === 'true');
  const measured = term => page.waitForFunction(t => document.querySelector('#lp-report .loop-sum')?.innerText.includes('“' + t + '”'), {}, term);
  const nothingApproved = async () => {
    assert.equal(await page.$('.loop-history li'), null, 'measuring must approve nothing');
    assert.equal(await page.$('#lp-decision-done'), null, 'measuring must show no decision notice');
    assert.equal(await page.$('[data-act="route-pause"]'), null, 'measuring must activate no rule');
  };

  // Manual measure: "retry" is blocked and offers a safer wording.
  await page.click('label:has([name="loop-rule-team"][value="Notifications"])');
  await page.click('[data-term="retry"]');
  assert.equal(await page.$eval('[name="loop-rule-team"]:checked', el => el.value), 'Payments',
    'choosing a proposed term restores the target of its corrections');
  await page.click('#lp-measure');
  await measured('retry');
  assert.equal(await blocked(), true);
  // Measure should reveal the verdict before the reviewer scrolls or types.
  await page.waitForFunction(() => {
    const verdict = document.querySelector('#lp-report .loop-blockers strong');
    if (!verdict) return false;
    const { top, bottom } = verdict.getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  }, { timeout: 1500 });
  if (capture) await capture(page, 'shop-blocked');
  assert.match(await report(), /fixes 2/i);
  assert.match(await page.$eval('#lp-report .loop-support', el => el.innerText), /Other tickets matching “retry”: SHOP-1/);
  const offer = await page.$eval('#lp-alternative', el => el.innerText);
  assert.match(offer, /“transaction” → Payments keeps the corrections behind this rule \(SHOP-2, SHOP-3\)/);
  assert.match(offer, /Other tickets matching “transaction”: SHOP-4 already agrees/);
  assert.match(offer, /Measuring it approves nothing/);
  await nothingApproved();

  // The offer's own button measures "transaction": SHOP-2 and SHOP-3 support it, SHOP-4 stays outside the corrections.
  await page.click('#lp-alternative [data-act="loop-alternative"]');
  await measured('transaction');
  assert.equal(await page.$eval('#lp-term', el => el.value), 'transaction');
  assert.equal(await blocked(), false);
  const viaOffer = await report();
  assert.match(viaOffer, /fixes 2/i);
  assert.match(await page.$eval('#lp-report .loop-support', el => el.innerText), /^Corrections behind this rule: SHOP-2, SHOP-3\. Other tickets matching “transaction”: SHOP-4\.$/);
  await nothingApproved();

  // Measuring the same words by hand gives the same report.
  await page.click('[data-term="transaction"]');
  await page.click('#lp-measure');
  await measured('transaction');
  assert.equal(await report(), viaOffer);
  await nothingApproved();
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
  assert.match(await page.$eval('.loop-activity', el => el.textContent), /Paused "transaction" → Payments/);
  assert.match(await page.$eval('.route-active', el => el.innerText), /Past approvals stay in the history/);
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
