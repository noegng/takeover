import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeTicket } from './route-ticket.mjs';

const request = { skill: 'Route to the owner', summary: 'Windowed restore fails' };

test('only the active instruction and fresh ticket reach the local router', async () => {
  const team = await routeTicket({ ...request, jira: 'clients' }, async (url, options) => {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(options.redirect, 'error');
    const { messages } = JSON.parse(options.body);
    assert.equal(messages[0].content, request.skill);
    assert.match(messages[1].content, /Windowed restore fails/);
    assert.doesNotMatch(messages[1].content, /clients/);
    return Response.json({ choices: [{ message: { content: 'streams' } }] });
  });
  assert.equal(team, 'streams');
});

test('rejects missing input and answers outside the supported teams', async () => {
  await assert.rejects(routeTicket({ ...request, summary: ' ' }), /title/i);
  await assert.rejects(routeTicket(request, async () =>
    Response.json({ choices: [{ message: { content: 'ask Bob' } }] })), /team/i);
});
