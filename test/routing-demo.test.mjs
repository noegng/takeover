// The ShopFlow reference router computes its predictions from fictitious titles, and the CI gate trusts only exit codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { route, VERSIONS } from '../examples/routing/router.mjs';

const dir = 'examples/routing/shared';
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const tickets = read(dir + '/tickets.json');
const keys = ['SHOP-1', 'SHOP-2', 'SHOP-3'];
const router = (...args) => spawnSync(process.execPath, ['examples/routing/router.mjs', ...args], { encoding: 'utf8' });
const scratch = () => mkdtempSync(join(tmpdir(), 'routing-demo-'));

test('each version routes the titles with its own ordered rules', () => {
  assert.deepEqual(route('active', tickets, keys), read(dir + '/active.json'));
  assert.deepEqual(route('retry', tickets, keys), read(dir + '/retry.json'));
  assert.deepEqual(route('transaction', tickets, keys), read(dir + '/transaction.json'));
});

test('the candidate rule takes precedence over the active rules it shares a title with', () => {
  // SHOP-1 mentions both "retry" and "notifications": only the candidate's first rule decides.
  assert.equal(VERSIONS.retry[0].term, 'retry');
  assert.deepEqual(VERSIONS.retry.slice(1), VERSIONS.active);
  const [shop1] = route('retry', [{ key: 'SHOP-1', title: 'Receipt email retry sends two notifications' }], ['SHOP-1']);
  assert.equal(shop1.team, 'Payments');
});

test('predictions depend on titles, never on the expected teams of the export', () => {
  const out = scratch();
  const exportFile = (expected, file) => {
    writeFileSync(join(out, file), JSON.stringify({ schema: 'takeover-tests/v1', project: 'SHOP',
      tests: keys.map(key => ({ key, expected })) }));
    return join(out, file);
  };
  for (const version of Object.keys(VERSIONS)) {
    const a = router('--version', version, '--keys', exportFile('Payments', 'a.json'), '--tickets', dir + '/tickets.json');
    const b = router('--version', version, '--keys', exportFile('Notifications', 'b.json'), '--tickets', dir + '/tickets.json');
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.stdout, b.stdout);
    assert.deepEqual(JSON.parse(a.stdout), read(dir + '/' + version + '.json'));
  }
  // A different title changes the answer: the output is computed, not stored.
  const retitle = title => tickets.map(t => t.key === 'SHOP-2' ? { ...t, title } : t);
  assert.equal(route('retry', retitle('Card transaction duplicated twice'), keys)[1].team, 'Checkout');
  assert.equal(route('retry', retitle('Card charged twice after retry'), keys)[1].team, 'Payments');
  assert.equal(route('transaction', retitle('Card charged twice after retry'), keys)[1].team, 'Checkout');
  assert.throws(() => route('transaction', retitle('Refund declined'), keys), /No rule of transaction routes SHOP-2/);
});

test('the router refuses to guess and exits 2 on bad input', () => {
  assert.throws(() => route('active', tickets, ['SHOP-9']), /No title for SHOP-9/);
  assert.throws(() => route('nope', tickets, keys), /Unknown version/);
  assert.throws(() => route('active', [...tickets, tickets[0]], keys), /Duplicate ticket/);
  assert.throws(() => route('active', [{ key: 'SHOP-1', title: 7 }], ['SHOP-1']), /title/);
  const tests = dir + '/takeover-tests.json';
  for (const args of [
    [],
    ['--version', 'nope', '--keys', tests, '--tickets', dir + '/tickets.json'],
    ['--version', 'active', '--keys', 'package.json', '--tickets', dir + '/tickets.json'],
    ['--version', 'active', '--keys', tests, '--tickets', 'missing.json'],
    ['--version', 'active', '--keys', tests],
  ]) {
    const result = router(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
  }
});

const gate = env => spawnSync('bash', ['examples/routing/ci-check.sh'], { encoding: 'utf8', env: { ...process.env, ...env } });

test('the CI gate passes only when retry is blocked on SHOP-1 and transaction passes', () => {
  const result = gate({});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /retry: blocked \(exit 1\), failedTests SHOP-1/);
  assert.match(result.stdout, /transaction: passed \(exit 0\)/);
});

test('the CI gate fails on a broken router, an input error or an unexpected verdict', () => {
  const out = scratch();
  const fake = (name, body) => {
    const file = join(out, name + '.mjs');
    writeFileSync(file, body);
    return file;
  };
  const answers = rows => `console.log(JSON.stringify(${JSON.stringify(rows)}));`;
  const allPayments = keys.map(key => ({ key, team: 'Payments' }));
  const fakes = {
    // Exits 2 inside the router: an input error must not look like a block.
    crashes: fake('crashes', 'process.exit(2);'),
    // Malformed predictions make check-routing exit 2 instead of 1.
    malformed: fake('malformed', answers([{ key: 'SHOP-1' }])),
    // Every version agrees with the expected teams: retry is not blocked.
    lenient: fake('lenient', answers([{ key: 'SHOP-1', team: 'Notifications' }, { key: 'SHOP-2', team: 'Payments' },
      { key: 'SHOP-3', team: 'Payments' }])),
    // Every version sends everything to Payments: transaction is blocked too.
    strict: fake('strict', answers(allPayments)),
  };
  for (const [name, file] of Object.entries(fakes)) {
    const result = gate({ ROUTER: file });
    assert.equal(result.status, 1, name + ': ' + result.stdout + result.stderr);
    assert.match(result.stderr, /FAIL/, name);
  }
});

test('all versions can replay any subset of the six sample tickets, including the five V7 keys', () => {
  const others = [
    { key: 'SHOP-5', team: 'Checkout' },
    { key: 'SHOP-6', team: 'Notifications' },
  ];
  for (const version of Object.keys(VERSIONS)) {
    assert.deepEqual(route(version, tickets, [...keys, 'SHOP-5', 'SHOP-6']), [...read(dir + '/' + version + '.json'), ...others]);
    assert.deepEqual(route(version, tickets, ['SHOP-4']), [{ key: 'SHOP-4', team: 'Payments' }]);
  }
});
