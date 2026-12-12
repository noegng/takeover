// Rewinds a Jira REST v2 issue (GET /issue/{key}?expand=changelog) to a cutoff,
// for summary / issuetype / priority / status only. Fails closed: any doubt throws
// a ReplayError rather than returning a plausible-looking snapshot.
//
// Privacy: descriptions, comments, authors and assignees are never read.
// The output is built from scratch and holds only the four replayed fields.

export class ReplayError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReplayError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new ReplayError(code, message);
};

// kind 'text': the value is the string itself (changelog from/toString).
// kind 'ref':  the value is an {id, name} pair (changelog from/to ids + names).
const FIELDS = {
  summary: { kind: 'text', nullable: false },
  issuetype: { kind: 'ref', nullable: false },
  priority: { kind: 'ref', nullable: true },
  status: { kind: 'ref', nullable: false },
};
const FIELD_NAMES = Object.keys(FIELDS);

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:?\d{2})$/;

/** Strict parser: an explicit UTC offset is mandatory (no local-time guessing). Returns epoch ms. */
export function parseTimestamp(value, label) {
  const m = typeof value === 'string' ? TIMESTAMP.exec(value) : null;
  if (!m) fail('invalid_timestamp', `${label}: expected ISO-8601 with explicit offset, got ${JSON.stringify(value)}`);
  const [, y, mo, d, h, mi, s, frac = '', zone] = m;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
  const ms = Number(frac.padEnd(3, '0'));
  let offsetMin = 0;
  if (zone !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
    if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59) {
      fail('invalid_timestamp', `${label}: invalid offset in ${JSON.stringify(value)}`);
    }
  }
  const utc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const check = new Date(utc);
  const calendarOk =
    check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day &&
    hour < 24 && minute < 60 && second < 60;
  if (!calendarOk) fail('invalid_timestamp', `${label}: not a real date/time: ${JSON.stringify(value)}`);
  return utc - offsetMin * 60_000;
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v) => typeof v === 'string';

// A value is { key, out }: `key` is the identity compared along the chain,
// `out` is what the snapshot shows. `null` = field empty (priority only).
function currentValue(field, raw) {
  const spec = FIELDS[field];
  if (spec.kind === 'text') {
    if (!isString(raw)) fail('invalid_field', `fields.${field} must be a string`);
    return { key: raw, out: raw };
  }
  if (raw === null && spec.nullable) return null;
  if (!isObject(raw) || !isString(raw.id) || !isString(raw.name)) {
    fail('invalid_field', `fields.${field} must be an object with string id and name`);
  }
  return { key: raw.id, out: { id: raw.id, name: raw.name } };
}

// `toString` collides with Object.prototype.toString: only trust it as an own property.
const own = (item, name) => (Object.hasOwn(item, name) ? item[name] : undefined);

function changeValue(field, item, side, historyId) {
  const spec = FIELDS[field];
  const where = `history ${historyId}, ${field}.${side}`;
  const text = own(item, `${side}String`);
  if (spec.kind === 'text') {
    if (!isString(text)) fail('invalid_changelog', `${where}: summary change without ${side}String`);
    return { key: text, out: text };
  }
  const id = item[side];
  if (id === null || id === undefined) {
    if (spec.nullable && (text === null || text === undefined)) return null;
    fail('invalid_changelog', `${where}: missing id`);
  }
  if (!isString(id) || !isString(text)) fail('invalid_changelog', `${where}: id and name must be strings`);
  return { key: id, out: { id, name: text } };
}

const sameValue = (a, b) => (a === null || b === null ? a === b : a.key === b.key);

/** Extracts, validates and orders the replayable changes. Never touches other changelog fields' values. */
function collectChanges(issue, createdMs) {
  const changelog = issue.changelog;
  if (!isObject(changelog) || !Array.isArray(changelog.histories)) {
    fail('missing_changelog', 'issue has no changelog.histories (fetch with expand=changelog)');
  }
  const { histories } = changelog;
  if (changelog.startAt !== undefined && changelog.startAt !== 0) {
    fail('incomplete_history', `changelog.startAt is ${changelog.startAt}, expected 0`);
  }
  if (!Number.isInteger(changelog.total)) {
    fail('incomplete_history', 'changelog.total is missing: cannot prove the history is complete');
  }
  if (changelog.total !== histories.length) {
    fail('incomplete_history', `changelog.total=${changelog.total} but ${histories.length} histories present`);
  }

  const seenIds = new Set();
  const byField = Object.fromEntries(FIELD_NAMES.map((f) => [f, []]));
  for (const history of histories) {
    if (!isObject(history) || !isString(history.id) || !/^\d+$/.test(history.id)) {
      fail('invalid_changelog', 'history without a numeric string id');
    }
    if (seenIds.has(history.id)) fail('invalid_changelog', `duplicate history id ${history.id}`);
    seenIds.add(history.id);
    const atMs = parseTimestamp(history.created, `history ${history.id}.created`);
    if (!Array.isArray(history.items)) fail('invalid_changelog', `history ${history.id} has no items array`);

    const seenInHistory = new Set();
    for (const item of history.items) {
      if (!isObject(item) || !isString(item.field)) fail('invalid_changelog', `history ${history.id}: malformed item`);
      if (!FIELD_NAMES.includes(item.field)) continue; // description, assignee, … are left unread
      if (item.fieldtype !== undefined && item.fieldtype !== 'jira') {
        fail('ambiguous_field', `history ${history.id}: non-system field named "${item.field}"`);
      }
      if (seenInHistory.has(item.field)) {
        fail('ambiguous_order', `history ${history.id}: several "${item.field}" items in one entry`);
      }
      seenInHistory.add(item.field);
      if (atMs < createdMs) fail('inconsistent_history', `history ${history.id} predates issue creation`);
      byField[item.field].push({
        historyId: history.id,
        idBig: BigInt(history.id),
        atMs,
        from: changeValue(item.field, item, 'from', history.id),
        to: changeValue(item.field, item, 'to', history.id),
      });
    }
  }

  for (const [field, changes] of Object.entries(byField)) {
    changes.sort((a, b) => a.atMs - b.atMs || (a.idBig < b.idBig ? -1 : 1));
    for (let i = 1; i < changes.length; i++) {
      const [prev, next] = [changes[i - 1], changes[i]];
      if (prev.atMs === next.atMs) {
        fail('ambiguous_order', `${field}: histories ${prev.historyId} and ${next.historyId} share timestamp ${next.atMs}`);
      }
      if (prev.idBig > next.idBig) {
        fail('ambiguous_order', `${field}: history ids disagree with timestamps (${prev.historyId} vs ${next.historyId})`);
      }
    }
  }
  return byField;
}

/** Walks one field back from its current value to the cutoff, checking the whole chain. */
function rewindField(field, current, changes, cutoffMs, strict) {
  let source = 'fields';
  if (current === undefined) {
    // The snapshot omits this field (e.g. a `fields=` filter): the changelog tail is the only anchor.
    if (strict || changes.length === 0) {
      fail('missing_field', `fields.${field} is absent and cannot be anchored${strict ? ' (strict)' : ' (no changes to infer it from)'}`);
    }
    current = changes.at(-1).to;
    source = 'changelog_tail';
  }

  for (let i = 1; i < changes.length; i++) {
    if (!sameValue(changes[i - 1].to, changes[i].from)) {
      fail('inconsistent_chain', `${field}: history ${changes[i - 1].historyId} ends on a value that history ${changes[i].historyId} does not start from`);
    }
  }
  if (changes.length > 0 && !sameValue(changes.at(-1).to, current)) {
    fail('inconsistent_chain', `${field}: last change (history ${changes.at(-1).historyId}) does not lead to the current value`);
  }

  let value = current;
  let reversed = 0;
  for (let i = changes.length - 1; i >= 0 && changes[i].atMs > cutoffMs; i--) {
    value = changes[i].from;
    reversed++;
  }
  return { value: value === null ? null : value.out, reversed, source };
}

/**
 * @param {object} issue  Jira REST v2 issue JSON with expand=changelog
 * @param {string} cutoff ISO-8601 timestamp with explicit offset; changes at exactly `cutoff` are kept
 * @param {{strict?: boolean}} [options] strict: refuse to infer a field missing from `fields`
 */
export function replayAt(issue, cutoff, { strict = false } = {}) {
  const cutoffMs = parseTimestamp(cutoff, 'cutoff');
  if (!isObject(issue) || !isString(issue.key) || !isString(issue.id) || !isObject(issue.fields)) {
    fail('invalid_issue', 'expected a Jira issue with string key, id and a fields object');
  }
  const createdMs = parseTimestamp(issue.fields.created, 'fields.created');
  if (cutoffMs < createdMs) fail('cutoff_before_creation', `cutoff ${cutoff} predates the issue's creation`);

  const changes = collectChanges(issue, createdMs);
  const fields = {};
  const reversed = {};
  const anchors = {};
  for (const field of FIELD_NAMES) {
    const raw = issue.fields[field];
    const current = raw === undefined ? undefined : currentValue(field, raw);
    const result = rewindField(field, current, changes[field], cutoffMs, strict);
    fields[field] = result.value;
    reversed[field] = result.reversed;
    anchors[field] = result.source;
  }
  return {
    issue: { key: issue.key, id: issue.id },
    cutoff: new Date(cutoffMs).toISOString(),
    fields,
    replay: { reversedChanges: reversed, currentValueSource: anchors },
  };
}
