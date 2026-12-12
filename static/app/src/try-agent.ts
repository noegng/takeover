import './try-agent.css';
import { versionName } from './workspace.ts';
import { recordedRouting } from './routing-data.ts';
import type { Version } from './takeover-types.ts';

export function tryAgent(active: Version) {
  const panel = document.createElement('details');
  panel.className = 'try-agent';
  panel.innerHTML = `
    <summary>Try the active agent on a new ticket</summary>
    <form>
      <label>New Kafka bug · title
        <input name="summary" required maxlength="500" autocomplete="off">
      </label>
      <button type="submit">Route locally</button>
    </form>
    <output role="status">Uses the local model. No Jira ticket is created.</output>`;
  const form = panel.querySelector('form')!;
  const button = form.querySelector('button')!;
  const output = panel.querySelector('output')!;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const input = form.querySelector('input')!;
    const summary = input.value.trim();
    if (!summary) return;
    button.disabled = true;
    input.readOnly = true;
    output.textContent = 'Routing with ' + versionName(active) + '…';
    try {
      const response = await fetch('/__local-replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'route-ticket', skill: active.skill, summary }),
        signal: AbortSignal.timeout(60000),
      });
      const result = await response.json();
      if (!response.ok || !recordedRouting.labels.includes(result.team)) {
        throw new Error('No routing decision. Check that the local 7B model is running.');
      }
      output.textContent = versionName(active) + ' would route this bug to ' + result.team + '.';
    } catch (error) {
      output.textContent = error instanceof Error ? error.message : 'Local routing unavailable.';
    } finally {
      button.disabled = false;
      input.readOnly = false;
    }
  };
  form.oninput = () => { output.textContent = 'Uses the active instructions on this machine.'; };
  return panel;
}
