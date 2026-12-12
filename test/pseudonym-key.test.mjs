import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs';
import { createPseudonymKey } from '../src/pseudonym-key.mjs';

// Forge secret storage double: getSecret/setSecret with the FAIL_IF_EXISTS policy, each call yielding to the event loop
// so concurrent callers interleave as they would against the real store.
function secretStore({ failWrites = false } = {}) {
  const map = new Map();
  const writes = [];
  return {
    map, writes,
    async getSecret(key) {
      await Promise.resolve();
      return map.get(key);
    },
    async setSecret(key, value, options) {
      await Promise.resolve();
      writes.push({ key, value, options });
      if (failWrites) throw new Error('storage unavailable');
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && map.has(key)) throw new Error('key already exists');
      map.set(key, value);
    },
  };
}
const counter = () => { let n = 0; return () => `random-${++n}`; };

test('the first call creates the project key once, with FAIL_IF_EXISTS', async () => {
  const kvs = secretStore();
  const key = await createPseudonymKey(kvs, counter())('100');
  assert.equal(key, 'random-1');
  assert.deepEqual(kvs.writes, [{ key: 'pseudonym:100', value: 'random-1', options: { keyPolicy: 'FAIL_IF_EXISTS' } }]);
});

test('a stored key is reused without a new write', async () => {
  const kvs = secretStore();
  kvs.map.set('pseudonym:100', 'existing');
  const pseudonymKey = createPseudonymKey(kvs, counter());
  assert.equal(await pseudonymKey('100'), 'existing');
  assert.equal(await pseudonymKey('100'), 'existing');
  assert.equal(kvs.writes.length, 0);
});

test('concurrent first calls all get the first writer\'s key', async () => {
  const kvs = secretStore();
  const pseudonymKey = createPseudonymKey(kvs, counter());
  const keys = await Promise.all([pseudonymKey('100'), pseudonymKey('100'), pseudonymKey('100')]);
  assert.equal(kvs.writes.length, 3, 'every caller raced to write');
  assert.deepEqual(keys, ['random-1', 'random-1', 'random-1']);
  assert.equal(kvs.map.get('pseudonym:100'), 'random-1');
});

test('no key when storage refuses the write: the caller gets nothing to sign with', async () => {
  const kvs = secretStore({ failWrites: true });
  assert.equal(await createPseudonymKey(kvs, counter())('100'), undefined);
  assert.equal(kvs.map.size, 0);
});

test('each project has its own key', async () => {
  const kvs = secretStore();
  const pseudonymKey = createPseudonymKey(kvs, counter());
  assert.equal(await pseudonymKey('100'), 'random-1');
  assert.equal(await pseudonymKey('200'), 'random-2');
  assert.equal(await pseudonymKey('100'), 'random-1');
  assert.deepEqual([...kvs.map.keys()], ['pseudonym:100', 'pseudonym:200']);
});

test('the default key is two random UUIDs', async () => {
  const key = await createPseudonymKey(secretStore())('100');
  assert.match(key, /^([0-9a-f-]{36}){2}$/);
});
