// Offline rehearsal of the two-person check in docs/SHARING.md: the real `project` resolver (src/project.mjs)
// on the ShopFlow site double (static/app/scripts/shop.mjs: simulated Jira and simulated app storage).
// A member and a project administrator each get their own session; only the store is shared, and every step
// opens a fresh session, like a page reload. No Jira site, no Forge, no network: this is not an on-site test.
// Run: node scripts/verify-sharing.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { shopSite } from '../static/app/scripts/shop.mjs';

const CSV = readFileSync(new URL('../static/app/fixtures/shop-demo.csv', import.meta.url), 'utf8');
const ROLES = { member: { accountId: 'offline-member', admin: false }, admin: { accountId: 'offline-admin', admin: true } };
const RETRY = { term: 'retry', team: 'Payments' };
const TRANSACTION = { term: 'transaction', team: 'Payments' };

const ok = (reply, what) => {
  assert.equal(reply.ok, true, `${what}: ${reply.error}`);
  return reply;
};

async function protect(call, key, team, reason) {
  const { ticket } = ok(await call({ op: 'inspect', key }), `inspect ${key}`);
  return ok(await call({ op: 'save', key, team, reason, revision: ticket.revision }), `save ${key}`);
}

/** Runs each step of docs/SHARING.md and returns `[{ step, who, observed, ...facts }]`. */
export async function runSharingScenario() {
  let clock = Date.parse('2026-12-12T10:00:00.000Z');
  const site = shopSite(CSV, { now: () => new Date((clock += 1000)) });
  // A new session per step: nothing survives between steps except the shared store.
  const as = (who) => site.session(ROLES[who].accountId, { admin: ROLES[who].admin });
  const steps = [];
  const record = (step, who, facts) => steps.push({ step, who, ...facts });

  const saved = await protect(as('member'), 'SHOP-1', 'Notifications', 'Receipt emails stay with Notifications.');
  const mine = saved.tests.find((t) => t.key === 'SHOP-1');
  const memberView = ok(await as('member')({ op: 'routing' }), 'member routing');
  record('member-protects-shop-1', 'member', {
    actor: mine.actor, canManage: memberView.canManage,
    observed: `SHOP-1 protected as ${mine.team} by ${mine.actor}. Can manage rules: ${memberView.canManage}.`,
  });

  const adminView = ok(await as('admin')({ op: 'routing' }), 'admin routing');
  const found = adminView.tests.find((t) => t.key === 'SHOP-1');
  record('admin-finds-member-test', 'admin', {
    test: { key: found.key, team: found.team, actor: found.actor }, canManage: adminView.canManage,
    observed: `Admin reloads: SHOP-1 → ${found.team}, saved by ${found.actor}. Can manage rules: ${adminView.canManage}.`,
  });

  await protect(as('admin'), 'SHOP-2', 'Payments', 'Duplicated captures belong to Payments.');
  await protect(as('admin'), 'SHOP-3', 'Payments', 'Held authorizations belong to Payments.');
  const tests = ok(await as('admin')({ op: 'routing' }), 'routing').tests.map((t) => `${t.key}:${t.team}`).sort();
  record('admin-corrects-shop-2-3', 'admin', { tests, observed: `Shared tests: ${tests.join(', ')}.` });

  const retry = ok(await as('admin')({ op: 'simulate', rule: RETRY }), 'measure retry');
  const contradicted = retry.report.examples.filter((e) => e.outcome === 'breaks-test').map((e) => e.key);
  const refused = await as('admin')({ op: 'decide', choice: 'approve', rule: RETRY, revision: retry.revision, reason: '' });
  assert.equal(refused.ok, false, 'retry must not be approved');
  ok(await as('admin')({ op: 'decide', choice: 'reject', rule: RETRY, revision: retry.revision, reason: 'Contradicts the SHOP-1 test.' }), 'reject retry');
  record('admin-retry-blocked', 'admin', {
    approved: false, observed: `${refused.error} Contradicted test: ${contradicted.join(', ')}. Rejected with a reason.`,
  });

  const tx = ok(await as('admin')({ op: 'simulate', rule: TRANSACTION }), 'measure transaction');
  const approved = ok(await as('admin')({ op: 'decide', choice: 'approve', rule: TRANSACTION, revision: tx.revision, reason: 'Fixes SHOP-2 and SHOP-3.' }), 'approve transaction');
  const fixes = tx.report.counts.fixes;
  record('admin-approves-transaction', 'admin', {
    approved: true, fixes, observed: `transaction → Payments approved: ${fixes} fixes, ${tx.report.counts['breaks-test']} contradicted tests.`,
  });
  const ruleId = approved.activeRules.find((r) => r.term === TRANSACTION.term).id;

  const advice = ok(await as('member')({ op: 'suggest', key: 'SHOP-4' }), 'member suggest');
  record('member-sees-advice', 'member', { team: advice.team, observed: `Member reloads: SHOP-4 → ${advice.team} (${advice.source}).` });

  const denied = await as('member')({ op: 'pauseRule', id: ruleId });
  const stillActive = ok(await as('member')({ op: 'routing' }), 'member routing').activeRules.length;
  record('member-cannot-pause', 'member', { ok: denied.ok, rulesStillActive: stillActive, observed: denied.error });

  const paused = ok(await as('admin')({ op: 'pauseRule', id: ruleId }), 'admin pause');
  record('admin-pauses', 'admin', { rulesStillActive: paused.activeRules.length, observed: `Rule paused. Active rules: ${paused.activeRules.length}.` });

  const after = ok(await as('member')({ op: 'suggest', key: 'SHOP-4' }), 'member suggest after pause');
  const protectedTicket = ok(await as('member')({ op: 'suggest', key: 'SHOP-2' }), 'member suggest SHOP-2');
  const history = ok(await as('member')({ op: 'routing' }), 'member routing').history.map((d) => `${d.choice} ${d.rule.term}`);
  record('member-sees-pause', 'member', {
    team: after.team, protectedTeam: protectedTicket.team, history,
    observed: `Member reloads: SHOP-4 → ${after.team ?? 'no advice'} (${after.source}); SHOP-2 → ${protectedTicket.team} (${protectedTicket.source}); history: ${history.join(', ')}.`,
  });
  return steps;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Offline rehearsal, simulated Jira and storage. Not an on-site test.\n');
  for (const { step, who, observed } of await runSharingScenario()) console.log(`${step} [${who}]\n  ${observed}\n`);
}
