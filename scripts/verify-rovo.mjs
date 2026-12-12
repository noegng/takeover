// Offline rehearsal of the Rovo demo: the real Rovo action handler (src/rovo.mjs) on the ShopFlow project service
// (static/app/scripts/shop.mjs: the real project.mjs over simulated Jira and storage). No Rovo, no Jira, no network.
// It proves the lines the action returns, not what a live Rovo agent writes around them. See docs/ROVO.md.
// Run: node scripts/verify-rovo.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRovoCheck } from '../src/rovo.mjs';
import { shopProject } from '../static/app/scripts/shop.mjs';

const SHOP = { id: '10000', key: 'SHOP' };
const USER = { accountId: 'offline-rovo-reviewer' };
const CSV = readFileSync(new URL('../static/app/fixtures/shop-demo.csv', import.meta.url), 'utf8');
const RULE = { term: 'transaction', team: 'Payments' };

/** What the action needs from Jira as the user: SHOP is visible, any other project answers 404 like a hidden one. */
async function rovoRequest(path) {
  if (path === `/rest/api/3/project/${SHOP.key}`) return { ok: true, status: 200, json: async () => ({ ...SHOP }) };
  return { ok: false, status: 404, json: async () => ({}) };
}

/** Same ShopFlow state the demo page builds by hand: three protected tests, then the "transaction" rule approved. */
async function seedShopFlow(shop) {
  const tests = [['SHOP-1', 'Notifications'], ['SHOP-2', 'Payments'], ['SHOP-3', 'Payments']];
  for (const [key, team] of tests) {
    const { ticket } = await shop({ op: 'inspect', key });
    const saved = await shop({ op: 'save', key, team, reason: `Recorded routing for ${key}.`, revision: ticket.revision });
    assert.equal(saved.ok, true, `save ${key}: ${saved.error}`);
  }
  const measured = await shop({ op: 'simulate', rule: RULE });
  assert.equal(measured.ok, true, `simulate: ${measured.error}`);
  const decided = await shop({ op: 'decide', choice: 'approve', rule: RULE, revision: measured.revision, reason: 'Keeps receipt emails with Notifications.' });
  assert.equal(decided.ok, true, `approve: ${decided.error}`);
  return decided.activeRules.find((r) => r.term === RULE.term).id;
}

/**
 * Runs every step of docs/ROVO.md and returns `[{ step, prompt, input, line }]`.
 * `line` is the exact string the action hands to the agent.
 */
export async function runRovoScenario() {
  const shop = shopProject(CSV);
  const project = async ({ payload, context }) => {
    // The action must target the project it resolved, never one guessed from the prompt.
    assert.deepEqual(context, { extension: { project: SHOP } });
    return shop(payload);
  };
  const action = createRovoCheck(project, rovoRequest);
  const steps = [];
  const ask = async (step, prompt, input, context = USER) => {
    steps.push({ step, prompt, input, line: await action(input, context) });
  };

  const ruleId = await seedShopFlow(shop);
  await ask('test-blocked', 'Check whether team Checkout is the right one for SHOP-2', { issueKey: 'SHOP-2', team: 'Checkout' });
  await ask('test-pass', 'Check whether team Payments is the right one for SHOP-2', { issueKey: 'SHOP-2', team: 'Payments' });
  await ask('rule-suggest', 'Which team should SHOP-4 go to?', { issueKey: 'SHOP-4' });
  await ask('rule-blocked', 'Check whether team Checkout is the right one for SHOP-4', { issueKey: 'SHOP-4', team: 'Checkout' });
  const paused = await shop({ op: 'pauseRule', id: ruleId });
  assert.equal(paused.ok, true, `pause: ${paused.error}`);
  await ask('paused-suggest', 'Which team should SHOP-4 go to?', { issueKey: 'SHOP-4' });
  await ask('paused-check', 'Check whether team Checkout is the right one for SHOP-4', { issueKey: 'SHOP-4', team: 'Checkout' });
  await ask('test-survives-pause', 'Which team should SHOP-2 go to?', { issueKey: 'SHOP-2' });
  // Refusals: Rovo gave no user, the project is not visible to the user, the ticket is not visible in SHOP.
  await ask('refused-no-user', 'Check whether team Payments is the right one for SHOP-2', { issueKey: 'SHOP-2', team: 'Payments' }, {});
  await ask('refused-hidden-project', 'Which team should SECRET-1 go to?', { issueKey: 'SECRET-1' });
  await ask('refused-hidden-ticket', 'Check whether team Payments is the right one for SHOP-99', { issueKey: 'SHOP-99', team: 'Payments' });
  return steps;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { step, prompt, line } of await runRovoScenario()) console.log(`${step}\n  prompt: ${prompt}\n  action: ${line}\n`);
}
