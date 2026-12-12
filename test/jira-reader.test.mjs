import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readIssueSnapshot, createFetchRequestJira, JiraReadError } from '../src/jira-reader.mjs';

// No test may reach the network: any use of the real fetch fails loudly.
globalThis.fetch = () => {
  throw new Error('network access attempted in a test');
};

const FIELDS = 'summary,priority,status,issuetype,created,updated';

function issuePayload(overrides = {}) {
  return {
    id: '10001',
    key: 'SYN-1',
    self: 'https://example.atlassian.net/rest/api/3/issue/10001',
    fields: {
      summary: 'Payment loop',
      priority: { id: '2', name: 'High', self: 'https://x/priority/2', iconUrl: 'https://x/i.png' },
      status: { id: '1', name: 'Open', self: 'https://x/status/1', statusCategory: { id: 2, key: 'new', name: 'To Do', self: 'https://x/c' } },
      issuetype: { id: '10', name: 'Bug', subtask: false, avatarId: 1, iconUrl: 'https://x/t.png' },
      created: '2026-03-02T09:00:00.000+0000',
      updated: '2026-03-05T14:00:00.000+0000',
      description: 'SECRET-DESCRIPTION',
      assignee: { displayName: 'SECRET-ASSIGNEE' },
      reporter: { displayName: 'SECRET-REPORTER' },
      comment: { comments: [{ body: 'SECRET-COMMENT' }] },
      ...overrides,
    },
  };
}

function history(id, items, created = '2026-03-03T10:00:00.000+0000') {
  return {
    id,
    author: { accountId: 'SECRET-AUTHOR', displayName: 'SECRET-AUTHOR-NAME', emailAddress: 'secret@example.com' },
    created,
    historyMetadata: { activityDescription: 'SECRET-METADATA' },
    items,
  };
}

const priorityItem = {
  field: 'priority', fieldId: 'priority', fieldtype: 'jira',
  from: '3', fromString: 'Medium', to: '2', toString: 'High',
};
const statusItem = {
  field: 'status', fieldId: 'status', fieldtype: 'jira',
  from: '1', fromString: 'Open', to: '3', toString: 'In Progress',
};
const descriptionItem = {
  field: 'description', fieldId: 'description', fieldtype: 'jira',
  from: null, fromString: 'SECRET-OLD-DESC', to: null, toString: 'SECRET-NEW-DESC',
};
const customItem = {
  field: 'Status', fieldId: 'customfield_10500', fieldtype: 'custom',
  from: null, fromString: 'SECRET-CUSTOM', to: null, toString: 'SECRET-CUSTOM-2',
};

/**
 * Fake Jira: serves an issue and its changelog, `serverPageSize` entries per page at most.
 * `hooks.afterRequest(n, path)` lets a test mutate the world between requests.
 */
function fakeJira({ issue = issuePayload(), histories = [], serverPageSize = 100, hooks = {}, respond } = {}) {
  const world = { issue, histories };
  const paths = [];
  const requestJira = async (path) => {
    paths.push(path);
    if (respond) {
      const custom = respond(path, paths.length);
      if (custom) return custom;
    }
    const url = new URL(path, 'https://jira.invalid');
    let body;
    if (url.pathname.endsWith('/changelog')) {
      const startAt = Number(url.searchParams.get('startAt'));
      const asked = Number(url.searchParams.get('maxResults'));
      const size = Math.min(asked, serverPageSize);
      const values = world.histories.slice(startAt, startAt + size);
      body = { startAt, maxResults: size, total: world.histories.length, isLast: startAt + values.length >= world.histories.length, values };
    } else {
      body = world.issue;
    }
    hooks.afterRequest?.(paths.length, path, world);
    return { status: 200, json: async () => structuredClone(body) };
  };
  return { requestJira, paths, world };
}

const reply = (status, body = {}) => ({ status, json: async () => body });

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof JiraReadError, `expected JiraReadError, got ${err}`);
    assert.equal(err.code, code, err.message);
    return true;
  });
}

test('reads a normal issue and all changelog pages into an expand=changelog snapshot', async () => {
  const histories = [
    history('h1', [priorityItem], '2026-03-03T10:00:00.000+0000'),
    history('h2', [statusItem], '2026-03-04T10:00:00.000+0000'),
    history('h3', [statusItem], '2026-03-05T10:00:00.000+0000'),
  ];
  const { requestJira, paths } = fakeJira({ histories, serverPageSize: 2 });

  const snapshot = await readIssueSnapshot('SYN-1', { requestJira, pageSize: 2 });

  assert.deepEqual(paths, [
    `/rest/api/3/issue/SYN-1?fields=${FIELDS}`,
    '/rest/api/3/issue/SYN-1/changelog?startAt=0&maxResults=2',
    '/rest/api/3/issue/SYN-1/changelog?startAt=2&maxResults=2',
    `/rest/api/3/issue/SYN-1?fields=${FIELDS}`,
  ]);
  assert.deepEqual(snapshot, {
    id: '10001',
    key: 'SYN-1',
    fields: {
      summary: 'Payment loop',
      priority: { id: '2', name: 'High' },
      status: { id: '1', name: 'Open', statusCategory: { key: 'new', name: 'To Do' } },
      issuetype: { id: '10', name: 'Bug', subtask: false },
      created: '2026-03-02T09:00:00.000+0000',
      updated: '2026-03-05T14:00:00.000+0000',
    },
    changelog: {
      startAt: 0,
      maxResults: 3,
      total: 3,
      histories: histories.map((h) => ({ id: h.id, created: h.created, items: h.items })),
    },
  });
});

test('works with the default page size and an empty changelog', async () => {
  const { requestJira, paths } = fakeJira();
  const snapshot = await readIssueSnapshot('SYN-1', { requestJira });
  assert.equal(paths[1], '/rest/api/3/issue/SYN-1/changelog?startAt=0&maxResults=100');
  assert.deepEqual(snapshot.changelog, { startAt: 0, maxResults: 0, total: 0, histories: [] });
});

test('priority may be absent on a project that does not use it', async () => {
  const issue = issuePayload({ priority: null });
  const { requestJira } = fakeJira({ issue });
  assert.equal((await readIssueSnapshot('SYN-1', { requestJira })).fields.priority, null);
});

test('only whitelisted data survives: no author, no disallowed fields, no disallowed change content', async () => {
  const histories = [
    history('h1', [priorityItem, descriptionItem, customItem]),
    history('h2', [descriptionItem]), // nothing allowed left: whole entry dropped
    history('h3', [{ ...statusItem, extra: 'SECRET-EXTRA' }]),
  ];
  const { requestJira } = fakeJira({ histories });

  const snapshot = await readIssueSnapshot('SYN-1', { requestJira });
  const serialized = JSON.stringify(snapshot);

  assert.ok(!serialized.includes('SECRET'), `leaked: ${serialized}`);
  assert.ok(!('author' in snapshot.changelog.histories[0]));
  assert.deepEqual(snapshot.changelog.histories.map((h) => h.id), ['h1', 'h3']);
  assert.deepEqual(snapshot.changelog.histories[0].items, [priorityItem]);
  assert.deepEqual(snapshot.changelog.histories[1].items, [statusItem]);
  assert.deepEqual(Object.keys(snapshot.fields).sort(), ['created', 'issuetype', 'priority', 'status', 'summary', 'updated']);
  assert.equal(snapshot.changelog.total, 2);
  assert.equal(snapshot.changelog.maxResults, 2);
});

test('a system field is recognised from its name only when it is not a custom field', async () => {
  const noFieldId = { field: 'Priority', fieldtype: 'jira', from: '3', fromString: 'Medium', to: '2', toString: 'High' };
  const customNoFieldId = { field: 'Priority', fieldtype: 'custom', from: null, fromString: 'SECRET', to: null, toString: 'SECRET' };
  const { requestJira } = fakeJira({ histories: [history('h1', [noFieldId, customNoFieldId])] });
  const snapshot = await readIssueSnapshot('SYN-1', { requestJira });
  assert.deepEqual(snapshot.changelog.histories[0].items, [noFieldId]);
});

test('truncated changelog (isLast but fewer entries than total) is an error, not a partial snapshot', async () => {
  const respond = (path) => path.includes('/changelog')
    ? reply(200, { startAt: 0, maxResults: 1, total: 5, isLast: true, values: [history('h1', [priorityItem])] })
    : null;
  const { requestJira } = fakeJira({ respond });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira }), 'changelog_truncated');
});

test('an empty page before the end is non-progress', async () => {
  const respond = (path) => path.includes('startAt=1')
    ? reply(200, { startAt: 1, maxResults: 100, total: 3, isLast: false, values: [] })
    : null;
  const { requestJira } = fakeJira({
    histories: [history('h1', [priorityItem]), history('h2', [priorityItem]), history('h3', [priorityItem])],
    serverPageSize: 1,
    respond,
  });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1 }), 'non_progress');
});

test('a server that ignores startAt (repeats the same page) is non-progress', async () => {
  const respond = (path) => path.includes('/changelog')
    ? reply(200, { startAt: 0, maxResults: 1, total: 3, isLast: false, values: [history('h1', [priorityItem])] })
    : null;
  const { requestJira } = fakeJira({ respond });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1 }), 'non_progress');
});

test('stops at maxPages instead of looping', async () => {
  const many = Array.from({ length: 10 }, (_, i) => history(`h${i}`, [priorityItem]));
  const { requestJira, paths } = fakeJira({ histories: many, serverPageSize: 1 });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1, maxPages: 3 }), 'page_limit_exceeded');
  assert.equal(paths.filter((p) => p.includes('/changelog')).length, 3);
});

test('duplicate history ids across pages are rejected', async () => {
  const h = history('h1', [priorityItem]);
  const { requestJira } = fakeJira({ histories: [h, h], serverPageSize: 1 });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1 }), 'invalid_response');
});

for (const status of [401, 403]) {
  test(`HTTP ${status} on the issue is permission_denied`, async () => {
    const { requestJira, paths } = fakeJira({ respond: () => reply(status, { errorMessages: ['SECRET-BODY'] }) });
    await assert.rejects(readIssueSnapshot('SYN-1', { requestJira }), (err) => {
      assert.equal(err.code, 'permission_denied');
      assert.equal(err.status, status);
      assert.ok(!err.message.includes('SECRET'));
      return true;
    });
    assert.equal(paths.length, 1);
  });
}

test('HTTP 404 is not_found (Jira also answers 404 when the issue is hidden by permissions)', async () => {
  const { requestJira } = fakeJira({ respond: () => reply(404) });
  await assert.rejects(readIssueSnapshot('SYN-1', { requestJira }), (err) => {
    assert.equal(err.code, 'not_found');
    assert.match(err.message, /permission/i);
    return true;
  });
});

test('permission lost on a later changelog page is permission_denied, not a partial snapshot', async () => {
  const respond = (path) => path.includes('startAt=1') ? reply(403) : null;
  const { requestJira } = fakeJira({
    histories: [history('h1', [priorityItem]), history('h2', [priorityItem])],
    serverPageSize: 1,
    respond,
  });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1 }), 'permission_denied');
});

test('other HTTP failures and thrown errors are request_failed', async () => {
  const failing = fakeJira({ respond: () => reply(503) });
  await assert.rejects(readIssueSnapshot('SYN-1', { requestJira: failing.requestJira }), (err) => {
    assert.equal(err.code, 'request_failed');
    assert.equal(err.status, 503);
    return true;
  });
  const boom = new Error('socket hang up');
  await assert.rejects(
    readIssueSnapshot('SYN-1', { requestJira: async () => { throw boom; } }),
    (err) => err.code === 'request_failed' && err.cause === boom,
  );
});

test('a changed `updated` after the changelog was read means the issue moved during the fetch', async () => {
  const { requestJira } = fakeJira({
    histories: [history('h1', [priorityItem])],
    hooks: {
      afterRequest: (n, path, world) => {
        if (path.includes('/changelog')) world.issue = issuePayload({ updated: '2026-03-06T08:00:00.000+0000' });
      },
    },
  });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira }), 'issue_updated_during_fetch');
});

test('a changelog total that changes between pages means the issue moved during the fetch', async () => {
  const { requestJira } = fakeJira({
    histories: [history('h1', [priorityItem]), history('h2', [priorityItem])],
    serverPageSize: 1,
    hooks: {
      afterRequest: (n, path, world) => {
        if (path.includes('startAt=0')) world.histories.push(history('h3', [priorityItem]));
      },
    },
  });
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 1 }), 'issue_updated_during_fetch');
});

test('malformed responses are invalid_response', async () => {
  const cases = {
    'issue without fields': (path) => path.includes('/changelog') ? null : reply(200, { id: '1', key: 'SYN-1' }),
    'issue without summary': (path) => path.includes('/changelog') ? null : reply(200, issuePayload({ summary: undefined })),
    'body that is not JSON': () => ({ status: 200, json: async () => { throw new SyntaxError('bad json'); } }),
    'changelog without values': (path) => path.includes('/changelog') ? reply(200, { startAt: 0, total: 0 }) : null,
    'changelog without total': (path) => path.includes('/changelog') ? reply(200, { startAt: 0, values: [], isLast: true }) : null,
    'history without items': (path) => path.includes('/changelog')
      ? reply(200, { startAt: 0, total: 1, isLast: true, values: [{ id: 'h1', created: 'x' }] })
      : null,
  };
  for (const [name, respond] of Object.entries(cases)) {
    const { requestJira } = fakeJira({ respond });
    await assert.rejects(readIssueSnapshot('SYN-1', { requestJira }), (err) => {
      assert.ok(err instanceof JiraReadError, name);
      assert.equal(err.code, 'invalid_response', name);
      return true;
    }, name);
  }
});

test('rejects bad input before any request', async () => {
  const { requestJira, paths } = fakeJira();
  for (const key of ['', 'syn', '../SYN-1', 'SYN-1/changelog', 'SYN-1?expand=changelog', 42, undefined]) {
    await rejectsWith(readIssueSnapshot(key, { requestJira }), 'invalid_input');
  }
  await rejectsWith(readIssueSnapshot('SYN-1', {}), 'invalid_input');
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 0 }), 'invalid_input');
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, pageSize: 101 }), 'invalid_input');
  await rejectsWith(readIssueSnapshot('SYN-1', { requestJira, maxPages: 0 }), 'invalid_input');
  assert.equal(paths.length, 0);
});

test('accepts a numeric issue id', async () => {
  const { requestJira, paths } = fakeJira();
  await readIssueSnapshot('10001', { requestJira });
  assert.equal(paths[0], `/rest/api/3/issue/10001?fields=${FIELDS}`);
});

test('createFetchRequestJira: builds an absolute GET with injected auth and never touches global fetch', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return reply(200, { ok: true });
  };
  const requestJira = createFetchRequestJira({
    baseUrl: 'https://example.atlassian.net/',
    headers: { Authorization: 'Bearer FAKE' },
    fetch: fetchImpl,
  });
  const response = await requestJira('/rest/api/3/issue/SYN-1?fields=summary');
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, 'https://example.atlassian.net/rest/api/3/issue/SYN-1?fields=summary');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer FAKE');
  assert.equal(calls[0].init.headers.Accept, 'application/json');

  await assert.rejects(() => requestJira('https://evil.example/rest/api/3/issue/SYN-1'), /path/i);
  await assert.rejects(() => requestJira('/rest/api/3/../../x'), /path/i);
  assert.throws(() => createFetchRequestJira({ baseUrl: 'http://example.atlassian.net', fetch: fetchImpl }), /https/);
});

test('end to end through createFetchRequestJira with a fake fetch', async () => {
  const { requestJira: fake } = fakeJira({ histories: [history('h1', [priorityItem])] });
  const fetchImpl = async (url) => fake(new URL(url).pathname + new URL(url).search);
  const requestJira = createFetchRequestJira({ baseUrl: 'https://example.atlassian.net', fetch: fetchImpl });
  const snapshot = await readIssueSnapshot('SYN-1', { requestJira });
  assert.equal(snapshot.changelog.total, 1);
});
