// The recovery panel: a small DOM component that takeover.ts mounts before the workspace host (never inside .ws).
// Built with textContent only, since it shows model and server messages. Rebuilt only when its content changes.
import './recovery-panel.css';
import type { RecoveryStep, RecoveryView } from './recovery.ts';

export function mountRecoveryPanel(before: HTMLElement, choose: (step: RecoveryStep) => void) {
  // Present from the start and polite, so a panel that appears later is announced without taking the focus.
  const slot = document.createElement('div');
  slot.className = 'recovery-slot';
  slot.setAttribute('aria-live', 'polite');
  before.before(slot);
  let shown = 'null';

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };

  function list(title: string, lines: string[]) {
    const wrap = el('div', 'recovery-list');
    const ul = el('ul', '');
    for (const line of lines) ul.append(el('li', '', line));
    wrap.append(el('h3', '', title), ul);
    return wrap;
  }

  return function show(view: RecoveryView | null) {
    const next = JSON.stringify(view);
    if (next === shown) return;
    shown = next;
    const focused = slot.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.step : undefined;
    slot.replaceChildren();
    if (!view) {
      // The button that was used is gone: hand the focus back to the page title rather than to the body.
      if (focused) document.querySelector<HTMLElement>('#ws-title')?.focus();
      return;
    }
    const panel = el('section', 'recovery');
    panel.setAttribute('aria-labelledby', 'recovery-title');
    const title = el('h2', 'recovery-title', view.title);
    title.id = 'recovery-title';
    panel.append(title, el('p', 'recovery-summary', view.summary));
    const lists = el('div', 'recovery-lists');
    if (view.kept.length) lists.append(list('Still saved', view.kept));
    if (view.lost.length) lists.append(list('Not saved', view.lost));
    if (lists.childElementCount) panel.append(lists);
    const actions = el('div', 'recovery-actions');
    view.steps.forEach(({ step, label }, index) => {
      const button = el('button', index === 0 && step !== 'dismiss' ? 'recovery-btn recovery-btn-main' : 'recovery-btn', label);
      button.type = 'button';
      button.dataset.step = step;
      button.addEventListener('click', () => choose(step));
      actions.append(button);
    });
    panel.append(actions);
    slot.append(panel);
    if (!focused && document.activeElement?.id !== 'skill-text') panel.scrollIntoView({ block: 'nearest' });
    if (focused) (slot.querySelector<HTMLElement>(`[data-step="${focused}"]`) ?? slot.querySelector<HTMLElement>('button'))?.focus();
  };
}
