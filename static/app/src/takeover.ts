import { connectProject } from './project-bridge.ts';
import { createSession, stepAction } from './session.ts';
import { mountRecoveryPanel } from './recovery-panel.ts';
import { render } from './workspace.ts';
import type { SessionAction } from './session.ts';

const root = document.querySelector<HTMLElement>('#app')!;
const key = 'takeover.kafka.v1';
const local = import.meta.env.DEV ? () => import('./proposal.ts') : null;

/** localStorage for the shared decisions, sessionStorage for what this tab keeps apart; memory when refused. */
function store(area: () => Storage, name: string) {
  try {
    area().getItem(name);
    const read = () => area().getItem(name);
    const write = (value: string) => area().setItem(name, value);
    return { store: { read, write }, transient: false };
  } catch {
    let value: string | null = null;
    return { store: { read: () => value, write: (next: string) => { value = next; } }, transient: true };
  }
}

async function connection() {
  if (import.meta.env.MODE === 'demo') {
    const { shopProject } = await import('../scripts/shop.mjs');
    const { default: csv } = await import('../fixtures/shop-demo.csv?raw');
    return { key: 'SHOP', call: shopProject(csv) };
  }
  const fake = import.meta.env.DEV ? new URLSearchParams(location.search).get('fake-jira') : null;
  return fake !== null ? (await import('./fake-jira.ts')).fakeJiraProject(fake) : await connectProject();
}

async function start() {
  const project = await connection();
  if (project.key && !location.hash) history.replaceState(null, '', '#project');
  const shared = store(() => localStorage, key);
  const tab = store(() => sessionStorage, key + '.recovery');
  const dispatch = (action: SessionAction) => { void act(action); };
  const showRecovery = mountRecoveryPanel(root, (step) => {
    if (step === 'dismiss' && !window.confirm('Delete the recovery copy from this tab? Shared decisions will stay unchanged.')) return;
    if (step === 'review' || step === 'resume' || step === 'restore-draft') location.hash = 'proposal';
    dispatch(stepAction(step));
  });
  const act = createSession(shared.store, (view) => {
    if (shared.transient) view.notice = 'Storage unavailable. Decisions last only until reload. ' + view.notice;
    render(root, view, dispatch, project);
  }, local, { tab: tab.store, showRecovery, transient: shared.transient });
}

void start();
