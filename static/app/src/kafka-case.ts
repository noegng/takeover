// The recorded Kafka case, shown on the public demo's first screen (JURY-9822a23): Version B matches more Jira
// decisions than Version A, yet breaks a ticket A routed like Jira, and protecting that ticket blocks B.
// Every figure comes from the recording through the decision engine, never typed.
import { correct, evaluate, initialState, recordedVersion } from './decision.ts';
import { recordedRouting } from './routing-data.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const keys = (list: readonly string[]) => list.map((k) => `<span class="project-kafka-key">${esc(k)}</span>`).join(', ');

function kafkaCase() {
  const b = recordedVersion('B');
  const open = evaluate(initialState(), b);
  const jira = new Map(recordedRouting.cases.map((c) => [c.issueKey, c.jira]));
  const guarded = open.lost.reduce((s, issueKey) => correct(s, { issueKey, team: jira.get(issueKey)!, reason: 'Protected' }), initialState());
  return { ...open, blocked: evaluate(guarded, b).conflicts };
}

/** The card, or '' if the recording ever stopped showing B ahead on score yet blocked by a protected ticket. */
export function kafkaCaseView(): string {
  const { before, after, total, lost, blocked } = kafkaCase();
  if (after <= before || !lost.length || !blocked.length) return '';
  const recorded = new Date(recordedRouting.recordedOn).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `<aside class="project-kafka" aria-labelledby="pj-kafka-title">
      <p class="project-kafka-label">Real Kafka tickets · recorded ${recorded}</p>
      <h2 id="pj-kafka-title">Version B scores higher, yet breaks ${keys(lost)}</h2>
      <dl class="project-kafka-figures">
        <div><dt>Version A</dt><dd>${before}/${total}</dd></div>
        <div><dt>Version B</dt><dd>${after}/${total} <span class="project-kafka-gain">+${after - before}</span></dd></div>
      </dl>
      <p>Save ${keys(blocked)} as a test and Version B is blocked.</p>
      <a class="project-kafka-link" href="#home">Open the Kafka case <span aria-hidden="true">→</span></a>
    </aside>`;
}
