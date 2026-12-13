import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadJson, parseExport, exportText } from './test-export.ts';

test('the export keeps exactly schema, project and each key with its expected component', () => {
  const data = parseExport({ schema: 'takeover-tests/v1', project: 'SHOP', tests: [{ key: 'SHOP-1', expected: 'Notifications' }] }, 'SHOP');
  assert.ok(data);
  assert.equal(exportText(data), '{\n  "schema": "takeover-tests/v1",\n  "project": "SHOP",\n  "tests": [\n    {\n      "key": "SHOP-1",\n      "expected": "Notifications"\n    }\n  ]\n}\n');
  assert.equal(parseExport(null, 'SHOP'), null);
  assert.equal(parseExport({ schema: 'takeover-tests/v1', project: 'SHOP', tests: [{ key: 'SHOP-0', expected: 'A' }] }, 'SHOP'), null);
  assert.equal(parseExport({ schema: 'takeover-tests/v1', project: 'SHOP', tests: [{ key: 'SHOP-1', expected: ' A' }] }, 'SHOP'), null);
});

test('the download goes through a Blob link named takeover-tests.json, and reports when it cannot start', async () => {
  assert.equal(downloadJson('takeover-tests.json', '{}'), false, 'no document here');
  const clicked: Record<string, unknown>[] = [];
  const doc = globalThis as { document?: unknown };
  const revoked: string[] = [];
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (blob: Blob) => { assert.equal(blob.type, 'application/json'); return 'blob:1'; };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
  doc.document = {
    body: { append() {} },
    createElement: (tag: string) => {
      assert.equal(tag, 'a');
      const a: Record<string, unknown> = { remove() {} };
      a.click = () => clicked.push({ href: a.href, download: a.download });
      return a;
    },
  };
  try {
    assert.equal(downloadJson('takeover-tests.json', '{}'), true);
    assert.deepEqual(clicked, [{ href: 'blob:1', download: 'takeover-tests.json' }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(revoked, ['blob:1']);
  } finally {
    delete doc.document;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
});

test('a malformed component rejected by CI cannot be offered as a download', () => {
  for (const expected of ['Ledger!', 'Ledger.', 'Pay\nments']) {
    const data = { schema: 'takeover-tests/v1', project: 'SHOP', tests: [{ key: 'SHOP-1', expected }] };
    assert.equal(parseExport(data, 'SHOP'), null);
  }
});
