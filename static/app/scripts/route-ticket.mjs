import { runSkill } from '../../../src/skills.mjs';
import { callLocalModel } from './local-model.mjs';
import run from '../src/routing-run.json' with { type: 'json' };

export async function routeTicket({ summary, skill }, fetchImpl = fetch, signal) {
  if (typeof summary !== 'string' || !summary.trim() || summary.length > 500) {
    throw new Error('Enter a ticket title of up to 500 characters.');
  }
  if (typeof skill !== 'string' || !skill.trim() || skill.length > 10_000) {
    throw new Error('Invalid active instructions.');
  }
  const input = {
    asOf: new Date().toISOString(),
    summary: summary.trim(),
    issueType: 'Bug',
    status: 'Open',
  };
  const team = await runSkill({
    chat: ({ messages }) => callLocalModel(fetchImpl, messages, signal),
    skill,
    input,
  });
  if (!run.labels.includes(team)) throw new Error('The model did not return a single known team.');
  return team;
}
