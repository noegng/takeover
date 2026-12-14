import test from 'node:test';
import assert from 'node:assert/strict';
import { coachHeader } from './coach-view.ts';

const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('the session header shows, in visible text, how this session relates to the remaining disagreements', () => {
  const text = visible(coachHeader(2, 5, 7));
  assert.match(text, /2 of 5 reviewed/);
  assert.match(text, /5 disagreements in this session · 7 more after it/);
  assert.doesNotMatch(coachHeader(2, 5, 7), /title="/, 'the second scale must not hide in a tooltip');
});

test('the session header follows the queue as it shrinks', () => {
  assert.match(visible(coachHeader(0, 5, 1)), /5 disagreements in this session · 1 more after it/);
  assert.match(visible(coachHeader(1, 2, 0)), /2 disagreements in this session · none after it/);
  assert.match(visible(coachHeader(0, 1, 0)), /1 disagreement in this session · none after it/);
});
