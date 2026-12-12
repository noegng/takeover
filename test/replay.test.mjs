import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReplayError, parseTimestamp, replayAt } from '../src/replay.mjs';

const ref = (id, name) => ({ id, name });
const SECRETS = ['SECRET-DESC', 'SECRET-COMMENT', 'SECRET-AUTHOR', 'SECRET-ASSIGNEE', 'secret-avatar'];

// Issue created 10:00, then: status Open→In Progress (10:10), summary A→B (10:20),
// priority Minor→Major (10:30), issuetype Bug→Task (10:40), status In Progress→Done (10:50).
function issue(overrides = {}) {
  const author = { name: 'SECRET-AUTHOR', displayName: 'SECRET-AUTHOR', avatarUrls: { '16x16': 'secret-avatar' } };
  const item = (field, from, fromString, to, toString) => ({ field, fieldtype: 'jira', from, fromString, to, toString });
  const history = (id, created, ...items) => ({ id, created, author, items });
  const base = {
    id: '1',
    key: 'T-1',
    fields: {
      created: '2024-01-01T10:00:00.000+0000',
      summary: 'B',
      issuetype: ref('3', 'Task'),
      priority: ref('2', 'Major'),
      status: ref('5', 'Done'),
      description: 'SECRET-DESC',
      assignee: { name: 'SECRET-ASSIGNEE' },
      comment: { comments: [{ body: 'SECRET-COMMENT', author }] },
    },
    changelog: {
      startAt: 0,
      maxResults: 100,
      total: 5,
      histories: [
        history('101', '2024-01-01T10:10:00.000+0000', item('status', '1', 'Open', '4', 'In Progress')),
        history('102', '2024-01-01T10:20:00.000+0000', item('summary', null, 'A', null, 'B'), item('description', null, 'SECRET-DESC', null, 'x')),
        history('103', '2024-01-01T10:30:00.000+0000', item('priority', '1', 'Minor', '2', 'Major')),
        history('104', '2024-01-01T10:40:00.000+0000', item('issuetype', '2', 'Bug', '3', 'Task')),
        history('105', '2024-01-01T10:50:00.000+0000', item('status', '4', 'In Progress', '5', 'Done')),
      ],
    },
  };
  const merged = structuredClone(base);
  if (overrides.fields) Object.assign(merged.fields, overrides.fields);
  if (overrides.changelog) Object.assign(merged.changelog, overrides.changelog);
  return merged;
}

const at = (cutoff, data = issue(), options) => replayAt(data, cutoff, options);
const refuses = (code, fn) => assert.throws(fn, (e) => e instanceof ReplayError && e.code === code, `expected ${code}`);
const item = (field, from, fromString, to, toString, extra = {}) => ({ field, fieldtype: 'jira', from, fromString, to, toString, ...extra });
const history = (id, created, ...items) => ({ id, created, items });

test('rewinds all four fields to each point in the timeline', () => {
  assert.deepEqual(at('2024-01-01T10:05:00Z').fields, {
    summary: 'A', issuetype: ref('2', 'Bug'), priority: ref('1', 'Minor'), status: ref('1', 'Open'),
  });
  assert.deepEqual(at('2024-01-01T10:25:00Z').fields, {
    summary: 'B', issuetype: ref('2', 'Bug'), priority: ref('1', 'Minor'), status: ref('4', 'In Progress'),
  });
  assert.deepEqual(at('2024-01-01T10:45:00Z').fields, {
    summary: 'B', issuetype: ref('3', 'Task'), priority: ref('2', 'Major'), status: ref('4', 'In Progress'),
  });
  assert.deepEqual(at('2024-02-01T00:00:00Z').fields, {
    summary: 'B', issuetype: ref('3', 'Task'), priority: ref('2', 'Major'), status: ref('5', 'Done'),
  });
});

test('a change stamped exactly at the cutoff is kept; one millisecond earlier it is reversed', () => {
  assert.equal(at('2024-01-01T10:50:00.000Z').fields.status.id, '5');
  assert.equal(at('2024-01-01T10:49:59.999Z').fields.status.id, '4');
});

test('cutoff offsets are honoured and output is normalised to UTC', () => {
  const out = at('2024-01-01T12:25:00+02:00');
  assert.equal(out.cutoff, '2024-01-01T10:25:00.000Z');
  assert.equal(out.fields.status.id, '4');
  assert.equal(at('2024-01-01T12:25:00+0200').cutoff, out.cutoff);
});

test('histories delivered out of order are sorted before replay', () => {
  const data = issue();
  data.changelog.histories.reverse();
  assert.deepEqual(at('2024-01-01T10:05:00Z', data).fields, at('2024-01-01T10:05:00Z').fields);
});

test('output carries no description, comment or identity', () => {
  const text = JSON.stringify(at('2024-01-01T10:05:00Z'));
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `leaked ${secret}`);
  assert.deepEqual(Object.keys(at('2024-01-01T10:05:00Z')).sort(), ['cutoff', 'fields', 'issue', 'replay']);
  assert.deepEqual(Object.keys(at('2024-01-01T10:05:00Z').fields).sort(), ['issuetype', 'priority', 'status', 'summary']);
});

test('changes to other fields are ignored, even when malformed', () => {
  const data = issue();
  data.changelog.histories[1].items.push({ field: 'description', from: 12, fromString: {}, to: [], toString: 7 });
  assert.equal(at('2024-01-01T10:05:00Z', data).fields.summary, 'A');
});

test('a field absent from `fields` is anchored on the changelog tail and flagged as such', () => {
  const data = issue();
  delete data.fields.status;
  const out = at('2024-01-01T10:45:00Z', data);
  assert.deepEqual(out.fields.status, ref('4', 'In Progress'));
  assert.equal(out.replay.currentValueSource.status, 'changelog_tail');
  assert.equal(out.replay.currentValueSource.summary, 'fields');
  assert.equal(at('2024-02-01T00:00:00Z', data).fields.status.id, '5');
});

test('strict mode refuses to infer an absent field', () => {
  const data = issue();
  delete data.fields.status;
  refuses('missing_field', () => at('2024-01-01T10:45:00Z', data, { strict: true }));
});

test('an absent field with no changelog entries cannot be reconstructed', () => {
  const data = issue();
  delete data.fields.priority;
  data.changelog.histories = data.changelog.histories.filter((h) => !h.items.some((i) => i.field === 'priority'));
  data.changelog.total = data.changelog.histories.length;
  refuses('missing_field', () => at('2024-01-01T10:45:00Z', data));
});

test('priority may legitimately be empty', () => {
  const data = issue({ fields: { priority: null } });
  data.changelog.histories[2] = history('103', '2024-01-01T10:30:00.000+0000', item('priority', '1', 'Minor', null, null));
  assert.equal(at('2024-02-01T00:00:00Z', data).fields.priority, null);
  assert.deepEqual(at('2024-01-01T10:29:00Z', data).fields.priority, ref('1', 'Minor'));
});

test('real Jira shape: `toString` read as own property, fieldId tolerated', () => {
  const data = issue();
  data.changelog.histories[0].items[0].fieldId = 'status';
  assert.equal(at('2024-01-01T10:05:00Z', data).fields.status.name, 'Open');
});

// ---- fail closed -----------------------------------------------------------

test('refuses when there is no changelog', () => {
  const data = issue();
  delete data.changelog;
  refuses('missing_changelog', () => at('2024-01-01T10:05:00Z', data));
});

test('refuses truncated or unprovable histories', () => {
  refuses('incomplete_history', () => at('2024-01-01T10:05:00Z', issue({ changelog: { total: 6 } })));
  refuses('incomplete_history', () => at('2024-01-01T10:05:00Z', issue({ changelog: { total: 4 } })));
  refuses('incomplete_history', () => at('2024-01-01T10:05:00Z', issue({ changelog: { startAt: 2 } })));
  const noTotal = issue();
  delete noTotal.changelog.total;
  refuses('incomplete_history', () => at('2024-01-01T10:05:00Z', noTotal));
});

test('refuses a chain whose tail does not reach the current value', () => {
  refuses('inconsistent_chain', () => at('2024-01-01T10:05:00Z', issue({ fields: { status: ref('9', 'Closed') } })));
  refuses('inconsistent_chain', () => at('2024-01-01T10:05:00Z', issue({ fields: { summary: 'C' } })));
});

test('refuses a chain broken in the middle, even when the break precedes the cutoff', () => {
  const data = issue();
  data.changelog.histories[4].items[0].from = '7'; // status: 4 → 5 becomes 7 → 5
  refuses('inconsistent_chain', () => at('2024-01-01T10:45:00Z', data));
  refuses('inconsistent_chain', () => at('2024-01-01T10:05:00Z', data));
});

test('refuses a broken summary chain', () => {
  const data = issue();
  data.changelog.histories.push(history('106', '2024-01-01T10:55:00.000+0000', item('summary', null, 'X', null, 'B')));
  data.changelog.total = 6;
  refuses('inconsistent_chain', () => at('2024-01-01T10:05:00Z', data));
});

test('refuses a field that would be empty at the cutoff when it cannot be', () => {
  const data = issue();
  data.changelog.histories[0].items[0].from = null;
  data.changelog.histories[0].items[0].fromString = null;
  refuses('invalid_changelog', () => at('2024-01-01T10:05:00Z', data));
});

test('refuses ambiguous ordering', () => {
  const sameInstant = issue();
  sameInstant.changelog.histories[4].created = '2024-01-01T10:10:00.000+0000'; // two status changes at 10:10
  refuses('ambiguous_order', () => at('2024-01-01T10:05:00Z', sameInstant));

  const idsDisagree = issue();
  idsDisagree.changelog.histories[4].id = '100'; // later status change carries a smaller id
  refuses('ambiguous_order', () => at('2024-01-01T10:05:00Z', idsDisagree));

  const twoInOne = issue();
  twoInOne.changelog.histories[0].items.push(item('status', '4', 'In Progress', '5', 'Done'));
  refuses('ambiguous_order', () => at('2024-01-01T10:05:00Z', twoInOne));
});

test('same-instant changes on different fields are not ambiguous', () => {
  const data = issue();
  data.changelog.histories[2].created = data.changelog.histories[1].created; // summary + priority at 10:20
  assert.equal(at('2024-01-01T10:05:00Z', data).fields.priority.id, '1');
});

test('refuses duplicate history ids and malformed histories', () => {
  const dup = issue();
  dup.changelog.histories[1].id = '101';
  refuses('invalid_changelog', () => at('2024-01-01T10:05:00Z', dup));
  const noItems = issue();
  delete noItems.changelog.histories[0].items;
  refuses('invalid_changelog', () => at('2024-01-01T10:05:00Z', noItems));
  const noId = issue();
  delete noId.changelog.histories[0].id;
  refuses('invalid_changelog', () => at('2024-01-01T10:05:00Z', noId));
});

test('refuses a system-field name carried by a non-system (custom) field', () => {
  const data = issue();
  data.changelog.histories[0].items[0].fieldtype = 'custom';
  refuses('ambiguous_field', () => at('2024-01-01T10:05:00Z', data));
});

test('refuses history that predates creation, and a cutoff that predates creation', () => {
  const data = issue();
  data.changelog.histories[0].created = '2023-12-31T10:00:00.000+0000';
  refuses('inconsistent_history', () => at('2024-01-01T10:05:00Z', data));
  refuses('cutoff_before_creation', () => at('2024-01-01T09:59:59.999Z'));
});

test('refuses malformed current fields and malformed issues', () => {
  refuses('invalid_field', () => at('2024-01-01T10:05:00Z', issue({ fields: { status: { id: 5, name: 'Done' } } })));
  refuses('invalid_field', () => at('2024-01-01T10:05:00Z', issue({ fields: { summary: 42 } })));
  refuses('invalid_field', () => at('2024-01-01T10:05:00Z', issue({ fields: { status: null } })));
  refuses('invalid_issue', () => replayAt({}, '2024-01-01T10:05:00Z'));
  refuses('invalid_issue', () => replayAt(null, '2024-01-01T10:05:00Z'));
  refuses('invalid_timestamp', () => at('2024-01-01T10:05:00Z', issue({ fields: { created: 'yesterday' } })));
});

test('timestamps: explicit offset required, real calendar dates only', () => {
  assert.equal(parseTimestamp('2024-06-20T10:22:48.252+0000', 't'), Date.UTC(2024, 5, 20, 10, 22, 48, 252));
  assert.equal(parseTimestamp('2024-06-20T10:22:48Z', 't'), Date.UTC(2024, 5, 20, 10, 22, 48));
  assert.equal(parseTimestamp('2024-06-20T12:22:48+02:00', 't'), Date.UTC(2024, 5, 20, 10, 22, 48));
  assert.equal(parseTimestamp('2024-06-20T10:22:48.5Z', 't'), Date.UTC(2024, 5, 20, 10, 22, 48, 500));
  for (const bad of ['2024-06-20T10:22:48', '2024-06-20', '2024-02-30T00:00:00Z', '2024-06-20T24:00:00Z',
    '2024-06-20T10:22:48+25:00', '2024-06-20T10:22:48+00:99', '', null, 17]) {
    refuses('invalid_timestamp', () => parseTimestamp(bad, 't'));
  }
});
