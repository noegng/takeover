import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swipeChoice, swipeIntent, deckProgress, bindSwipe } from './deck.ts';
import { initialState, correct, forget } from './decision.ts';

test('a short drag or vertical scroll does not choose a route', () => {
  assert.equal(swipeChoice(40, 0), null);
  assert.equal(swipeChoice(85, 100), null);
  assert.equal(swipeChoice(-92, 12), 'agent');
  assert.equal(swipeChoice(105, -25), 'jira');
});

test('passing a card never counts as a review and undo restores it', () => {
  const start = initialState();
  const first = deckProgress(start, []);
  assert.equal(first.total, 12);
  const key = first.ticket!.issueKey;
  const skipped = deckProgress(start, [key]);
  assert.equal(skipped.done, 0);
  assert.notEqual(skipped.ticket!.issueKey, key);
  const saved = correct(start, {issueKey:key, team:'streams', reason:'Streams owns task recreation'});
  assert.equal(deckProgress(saved, []).done, 1);
  assert.equal(deckProgress(forget(saved, key), []).done, 0);
  const end = deckProgress(start, Object.keys(start.active.answers));
  assert.equal(end.ticket, undefined);
  assert.equal(end.left, 12);
});

test('the first move decides between waiting, swiping and scrolling', () => {
  assert.equal(swipeIntent(4, 6), 'wait');
  assert.equal(swipeIntent(14, 6), 'swipe');
  assert.equal(swipeIntent(-14, -13), 'swipe');
  assert.equal(swipeIntent(6, 14), 'scroll');
  assert.equal(swipeIntent(12, 12), 'scroll');
  assert.equal(swipeIntent(2, 40, 'swipe'), 'swipe');
  assert.equal(swipeIntent(90, 12, 'scroll'), 'scroll');
});

// Minimal DOM: a root, a swipe card and its controls, enough for bindSwipe to run in node.
type Kind = 'free' | 'pair' | 'skip';
type Listener = { type: string; fn: (event: Event) => void; capture: boolean; once: boolean };
// Dispatch runs capture listeners before bubble ones, as a click does when it travels down to a button.
function fakeRoot() {
  let listeners: Listener[] = [];
  return {
    addEventListener(type: string, fn: Listener['fn'], options?: boolean | { capture?: boolean; once?: boolean }) {
      const o = typeof options === 'object' ? options : {};
      listeners.push({ type, fn, capture: !!o.capture, once: !!o.once });
    },
    removeEventListener(type: string, fn: Listener['fn']) {
      listeners = listeners.filter(l => l.type !== type || l.fn !== fn);
    },
    dispatchEvent(event: Event & { stopped?: boolean }) {
      event.stopImmediatePropagation = () => { event.stopped = true; };
      for (const capture of [true, false]) {
        for (const l of listeners.filter(l => l.type === event.type && l.capture === capture)) {
          if (event.stopped) return true;
          if (l.once) listeners = listeners.filter(x => x !== l);
          l.fn(event);
        }
      }
      return true;
    },
  } as unknown as HTMLElement;
}
function setup(options: { reduced?: boolean } = {}) {
  const clicks: string[] = [];
  const root = fakeRoot();
  const card = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    style: new Map<string, string>(),
    isConnected: true,
    captured: new Set<number>(),
    setPointerCapture(id: number) { this.captured.add(id); },
    hasPointerCapture(id: number) { return this.captured.has(id); },
    releasePointerCapture(id: number) {
      this.captured.delete(id);
      fire('lostpointercapture', 'free', { pointerId: id });
    },
    querySelector: (selector: string) => ({ click: () => clicks.push(selector) }),
  });
  Object.assign(card.style, {
    setProperty(this: Map<string, string>, k: string, v: string) { this.set(k, v); },
    removeProperty(this: Map<string, string>, k: string) { this.delete(k); },
  });
  const element = (kind: Kind) => ({
    closest: (selector: string) =>
      selector === '[data-swipe]' ? card : kind === 'free' ? null : { matches: (s: string) => kind === 'pair' && s === '.pair button[data-side]' },
  });
  const targets = { free: element('free'), pair: element('pair'), skip: element('skip') };
  globalThis.matchMedia = (() => ({ matches: options.reduced ?? false })) as unknown as typeof matchMedia;
  bindSwipe(root);
  const nativeClicks: string[] = [];
  root.addEventListener('click', () => nativeClicks.push('click'));
  function fire(type: string, kind: Kind, init: Record<string, unknown> = {}) {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { isPrimary: true, button: 0, pointerId: 1, clientX: 0, clientY: 0, ...init });
    Object.defineProperty(event, 'target', { value: type === 'lostpointercapture' && kind === 'free' ? card : targets[kind] });
    root.dispatchEvent(event);
    return event;
  }
  const drag = (kind: Kind, to: [number, number], end = 'pointerup') => {
    fire('pointerdown', kind);
    fire('pointermove', kind, { clientX: to[0], clientY: to[1] });
    fire(end, kind, { clientX: to[0], clientY: to[1] });
  };
  const click = () => root.dispatchEvent(new Event('click', { cancelable: true }));
  return { card, clicks, nativeClicks, fire, drag, click };
}

test('a swipe that starts on an option button chooses once and swallows the native click', async () => {
  const { card, clicks, nativeClicks, drag, click } = setup();
  drag('pair', [-120, 10]);
  assert.deepEqual(clicks, ['[data-side="agent"]']);
  assert.equal(card.captured.size, 0);
  assert.deepEqual(card.dataset, {});
  assert.equal(card.style.size, 0);
  click();
  assert.deepEqual(nativeClicks, []);
  await new Promise(done => setTimeout(done, 70));
  click();
  assert.deepEqual(nativeClicks, ['click']);
});

test('swiping right from the free area chooses the Jira side', () => {
  const { clicks, drag } = setup();
  drag('free', [110, -20]);
  assert.deepEqual(clicks, ['[data-side="jira"]']);
});

test('a short tap on an option is left to the normal click and never captured', () => {
  const { card, clicks, nativeClicks, drag, click } = setup();
  drag('pair', [3, 2]);
  assert.equal(card.captured.size, 0);
  click();
  assert.deepEqual(clicks, []);
  assert.deepEqual(nativeClicks, ['click']);
});

test('a vertical drag is never captured, chooses nothing and does not click the option under the pointer', async () => {
  const { card, clicks, nativeClicks, fire, click } = setup();
  fire('pointerdown', 'pair');
  fire('pointermove', 'pair', { clientY: 30 });
  fire('pointermove', 'pair', { clientX: 150, clientY: 30 });
  assert.equal(card.captured.size, 0);
  assert.equal(card.dataset.direction, undefined);
  fire('pointerup', 'pair', { clientX: 150, clientY: 30 });
  click();
  assert.deepEqual(clicks, []);
  assert.deepEqual(nativeClicks, []);
  await new Promise(done => setTimeout(done, 70));
  click();
  assert.deepEqual(nativeClicks, ['click']);
});

test('a browser cancel mid-swipe chooses nothing and the guard expires', async () => {
  const { card, clicks, nativeClicks, fire, click } = setup();
  fire('pointerdown', 'pair');
  fire('pointermove', 'pair', { clientX: -120 });
  fire('pointercancel', 'pair');
  fire('pointerup', 'pair', { clientX: -150 });
  assert.deepEqual(clicks, []);
  assert.deepEqual(card.dataset, {});
  click();
  assert.deepEqual(nativeClicks, []);
  await new Promise(done => setTimeout(done, 70));
  click();
  assert.deepEqual(nativeClicks, ['click']);
});

test('a drag that comes back under the threshold chooses nothing and blocks the stray click', () => {
  const { card, clicks, nativeClicks, fire, click } = setup();
  fire('pointerdown', 'pair');
  fire('pointermove', 'pair', { clientX: -120 });
  assert.equal(card.dataset.direction, 'agent');
  fire('pointermove', 'pair', { clientX: -30 });
  assert.equal(card.dataset.direction, '');
  fire('pointerup', 'pair', { clientX: -30 });
  click();
  assert.deepEqual(clicks, []);
  assert.deepEqual(nativeClicks, []);
});

test('lost pointer capture and a card replaced mid-gesture choose nothing', () => {
  const lost = setup();
  lost.fire('pointerdown', 'free');
  lost.fire('pointermove', 'free', { clientX: 100 });
  lost.fire('lostpointercapture', 'free');
  lost.fire('pointerup', 'free', { clientX: 100 });
  assert.deepEqual(lost.clicks, []);
  const gone = setup();
  gone.fire('pointerdown', 'free');
  gone.card.isConnected = false;
  gone.fire('pointermove', 'free', { clientX: 100 });
  gone.fire('pointerup', 'free', { clientX: 100 });
  assert.deepEqual(gone.clicks, []);
});

test('other controls, secondary pointers and non-primary buttons never start a swipe', () => {
  const { card, clicks, fire } = setup();
  for (const [kind, init] of [['skip', {}], ['free', { isPrimary: false }], ['free', { button: 2 }]] as const) {
    fire('pointerdown', kind, init);
    fire('pointermove', kind, { ...init, clientX: -120 });
    fire('pointerup', kind, { ...init, clientX: -120 });
  }
  assert.equal(card.captured.size, 0);
  assert.deepEqual(clicks, []);
});

test('a second finger does not steer or end the first gesture', () => {
  const { clicks, fire } = setup();
  fire('pointerdown', 'pair');
  fire('pointermove', 'pair', { clientX: -120 });
  fire('pointerup', 'pair', { pointerId: 2, clientX: 120 });
  assert.deepEqual(clicks, []);
  fire('pointerup', 'pair', { clientX: -120 });
  assert.deepEqual(clicks, ['[data-side="agent"]']);
});

test('reduced motion keeps the direction hint but skips the card shift', () => {
  const calm = setup({ reduced: true });
  calm.fire('pointerdown', 'free');
  calm.fire('pointermove', 'free', { clientX: -100 });
  assert.equal(calm.card.dataset.direction, 'agent');
  assert.equal(calm.card.style.has('--drag'), false);
  const normal = setup();
  normal.fire('pointerdown', 'free');
  normal.fire('pointermove', 'free', { clientX: -100 });
  assert.equal(normal.card.style.get('--drag'), '-60px');
});

test('touch capture transfers from an option to the card without cancelling the swipe', () => {
  const { clicks, fire } = setup();
  fire('pointerdown', 'pair');
  fire('pointermove', 'pair', { clientX: 120 });
  fire('lostpointercapture', 'pair');
  fire('pointerup', 'free', { clientX: 120 });
  assert.deepEqual(clicks, ['[data-side="jira"]']);
});

test('a new pointer action is never swallowed by the previous swipe', () => {
  const { drag, fire, click, nativeClicks } = setup();
  drag('pair', [120, 0]);
  fire('pointerdown', 'skip');
  click();
  assert.deepEqual(nativeClicks, ['click']);
});
