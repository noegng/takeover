import { ticketsFor } from './inbox.ts';
import { recordedRouting } from './routing-data.ts';
import type { AgentState } from './takeover-types.ts';

export function swipeChoice(dx: number, dy: number) {
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.4) return null;
  return dx < 0 ? 'agent' : 'jira';
}

export function deckProgress(state: AgentState, skipped: string[], priority?: string) {
  const pending = ticketsFor(state, '', 'pending');
  const total = recordedRouting.cases.filter(c => state.active.answers[c.issueKey] !== c.jira).length;
  const ticket = pending.find(c => c.issueKey === priority) ?? pending.find(c => !skipped.includes(c.issueKey));
  return { ticket, total, done: total - pending.length, left: pending.length };
}

const SLOP = 10;

/** Reads the first move of a gesture: keep waiting, own it as a horizontal swipe, or leave it to scrolling. Once decided, it stays. */
export function swipeIntent(dx: number, dy: number, decided: 'wait' | 'swipe' | 'scroll' = 'wait') {
  if (decided !== 'wait') return decided;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return 'wait';
  return Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'scroll';
}

// The swipe that already clicked a button, or the one that was cancelled, must not let the browser click it again.
function swallowNextClick(root: HTMLElement) {
  const stop = (event: Event) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const clear = () => {
    root.removeEventListener('click', stop, { capture: true });
    root.removeEventListener('pointerdown', clear, { capture: true });
    root.removeEventListener('keydown', clear, { capture: true });
  };
  root.addEventListener('click', stop, { capture: true, once: true });
  root.addEventListener('pointerdown', clear, { capture: true });
  root.addEventListener('keydown', clear, { capture: true });
  setTimeout(clear, 50);
}

type Gesture = { card: HTMLElement; pointerId: number; x: number; y: number; intent: 'wait' | 'swipe' | 'scroll'; reduced: boolean };

/**
 * Swipe on a card, from its free area or from the AI/Jira option buttons. Capture starts only once the move is
 * horizontal, so a short tap still reaches the button as a normal click and vertical scrolling stays native
 * (the card needs `touch-action: pan-y`). A swipe past the threshold clicks the option once; a swipe that was
 * cancelled or comes back under the threshold, or a drag that turned vertical, chooses nothing and lets no click through.
 */
export function bindSwipe(root: HTMLElement) {
  let gesture: Gesture | null = null;

  function finish(choose: boolean, end?: PointerEvent) {
    const g = gesture;
    gesture = null;
    if (!g) return;
    g.card.style.removeProperty('--drag');
    delete g.card.dataset.direction;
    delete g.card.dataset.swiping;
    if (g.intent === 'wait') return;
    const side = choose && g.intent === 'swipe' && end && g.card.isConnected ? swipeChoice(end.clientX - g.x, end.clientY - g.y) : null;
    if (g.card.hasPointerCapture(g.pointerId)) g.card.releasePointerCapture(g.pointerId);
    if (side) g.card.querySelector<HTMLButtonElement>(`[data-side="${side}"]`)?.click();
    swallowNextClick(root);
  }

  root.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    if (gesture) finish(false);
    const target = event.target as Element;
    const card = target.closest<HTMLElement>('[data-swipe]');
    if (!card || event.button !== 0) return;
    const control = target.closest('button,a,input,textarea,select,dialog,details');
    if (control && !control.matches('.pair button[data-side]')) return;
    gesture = {
      card, pointerId: event.pointerId, x: event.clientX, y: event.clientY, intent: 'wait',
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  });

  root.addEventListener('pointermove', event => {
    const g = gesture;
    if (!g || event.pointerId !== g.pointerId) return;
    if (!g.card.isConnected) return void (gesture = null);
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    const intent = swipeIntent(dx, dy, g.intent);
    if (intent === 'wait' || intent === 'scroll') {
      g.intent = intent;
      return;
    }
    if (g.intent === 'wait') {
      g.intent = 'swipe';
      g.card.setPointerCapture(g.pointerId);
      g.card.dataset.swiping = '';
    }
    g.card.dataset.direction = swipeChoice(dx, dy) ?? '';
    if (!g.reduced) g.card.style.setProperty('--drag', Math.max(-90, Math.min(90, dx * 0.6)) + 'px');
  });

  root.addEventListener('pointerup', event => {
    if (event.pointerId === gesture?.pointerId) finish(true, event);
  });
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === gesture?.pointerId) finish(false);
  };
  root.addEventListener('pointercancel', cancel);
  // Touch gives the innermost element implicit capture before we transfer it to the card.
  root.addEventListener('lostpointercapture', event => {
    if (event.target === gesture?.card) cancel(event);
  });
}
