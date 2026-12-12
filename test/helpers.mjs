// Offline fakes shared by the backend tests. Nothing here may reach the network.

globalThis.fetch = () => {
  throw new Error('network access attempted in a test');
};

export const FUTURE_STATUS = 'In Progress';
export const CURRENT_PRIORITY = 'High';
export const OLD_PRIORITY = 'Medium';
export const OLD_SUMMARY = 'Pay loop';
export const SUMMARY = 'Payment loop';
export const SECRETS = ['SECRET-DESCRIPTION', 'SECRET-ASSIGNEE', 'SECRET-COMMENT', 'SECRET-AUTHOR'];

// Timeline of SYN-7 (issue id 10007), all UTC:
//   03-02 09:00 created (Bug, Open, priority Medium, summary "Pay loop")
//   03-03 10:00 summary "Pay loop" -> "Payment loop"
//   03-03 11:00 priority Medium -> High
//   03-04 10:00 status Open -> In Progress
export const CREATED = '2026-03-02T09:00:00.000+0000';
export const SUMMARY_CHANGED_AT = '2026-03-03T10:00:00.000+0000';
export const PRIORITY_CHANGED_AT = '2026-03-03T11:00:00.000+0000';
export const STATUS_CHANGED_AT = '2026-03-04T10:00:00.000+0000';

const item = (field, from, fromString, to, toString) => ({ field, fieldId: field, fieldtype: 'jira', from, fromString, to, toString });
const entry = (id, created, items) => ({
  id,
  created,
  author: { accountId: 'SECRET-AUTHOR', displayName: 'SECRET-AUTHOR' },
  items,
});

export function timeline() {
  return [
    entry('201', SUMMARY_CHANGED_AT, [item('summary', null, OLD_SUMMARY, null, SUMMARY)]),
    entry('202', PRIORITY_CHANGED_AT, [item('priority', '3', OLD_PRIORITY, '2', CURRENT_PRIORITY)]),
    entry('203', STATUS_CHANGED_AT, [item('status', '1', 'Open', '3', FUTURE_STATUS)]),
  ];
}

export function issuePayload() {
  return {
    id: '10007',
    key: 'SYN-7',
    fields: {
      summary: SUMMARY,
      priority: { id: '2', name: CURRENT_PRIORITY },
      status: { id: '3', name: FUTURE_STATUS, statusCategory: { key: 'indeterminate', name: 'In Progress' } },
      issuetype: { id: '10', name: 'Bug', subtask: false },
      created: CREATED,
      updated: '2026-03-04T10:00:00.000+0000',
      description: SECRETS[0],
      assignee: { displayName: SECRETS[1] },
      comment: { comments: [{ body: SECRETS[2] }] },
    },
  };
}

/** Fake `requestJira(path)`: serves the issue and its changelog. `respond` can override any call. */
export function fakeJira({ histories = timeline(), issue = issuePayload(), respond } = {}) {
  const paths = [];
  const requestJira = async (path) => {
    paths.push(path);
    const custom = respond?.(path, paths.length);
    if (custom) return custom;
    const url = new URL(path, 'https://jira.invalid');
    if (url.pathname.endsWith('/changelog')) {
      const startAt = Number(url.searchParams.get('startAt'));
      const size = Number(url.searchParams.get('maxResults'));
      const values = histories.slice(startAt, startAt + size);
      const body = { startAt, maxResults: size, total: histories.length, isLast: startAt + values.length >= histories.length, values };
      return { status: 200, json: async () => structuredClone(body) };
    }
    return { status: 200, json: async () => structuredClone(issue) };
  };
  return { requestJira, paths };
}

/**
 * Fake `chat(prompt)`: records every prompt and answers `answer(prompt, callIndex)`
 * (a string, or a full response object). Defaults to echoing which skill ran.
 */
export function fakeChat(answer = (prompt) => `decision from: ${prompt.messages[0].content}`) {
  const prompts = [];
  const chat = async (prompt) => {
    prompts.push(structuredClone(prompt));
    const out = await answer(prompt, prompts.length - 1);
    if (typeof out === 'string') return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: out } }] };
    return out;
  };
  return { chat, prompts };
}

export const reply = (status, body = {}) => ({ status, json: async () => body });
