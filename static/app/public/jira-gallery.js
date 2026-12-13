// Screenshot viewer for jira.html. Without this script (or without <dialog>), each link opens the image itself.

/** Index reached from `index` after a step of `delta`, wrapping around `count` screenshots. */
export function wrap(index, delta, count) {
  return (index + delta + count) % count;
}

/**
 * Scroll offsets that keep `point` (tapped on the fitted image) under the centre of the viewport once the image
 * is shown at `zoomed` size, clamped to the scrollable range.
 */
export function zoomScroll(point, fitted, zoomed, viewport) {
  const axis = (at, from, to, view) => Math.round(Math.min(Math.max(at * (to / from) - view / 2, 0), Math.max(to - view, 0)));
  return { left: axis(point.x, fitted.width, zoomed.width, viewport.width), top: axis(point.y, fitted.height, zoomed.height, viewport.height) };
}

/** Scroll offsets after the pointer moved from `origin` to `point` while dragging a pane that was at `offset`: the image follows the pointer. */
export function dragScroll(origin, point, offset) {
  return { left: offset.left - (point.x - origin.x), top: offset.top - (point.y - origin.y) };
}

/** True once the pointer has travelled more than `slop` pixels from `origin`, so the gesture is a drag and not a click. */
export function isDrag(origin, point, slop = 4) {
  return Math.hypot(point.x - origin.x, point.y - origin.y) > slop;
}

if (typeof document !== 'undefined' && typeof HTMLDialogElement === 'function') {
  const dialog = document.getElementById('viewer');
  const pane = dialog.querySelector('.viewer-pane');
  const title = document.getElementById('viewer-title');
  const count = document.getElementById('viewer-count');
  const caption = dialog.querySelector('.viewer-caption');
  const zoomButton = dialog.querySelector('[data-act="zoom"]');
  const links = [...document.querySelectorAll('main a.shot')];
  // Each screenshot belongs to the section heading above it.
  const headings = links.map((link) => {
    let node = link.closest('figure');
    while (node && node.tagName !== 'H2') node = node.previousElementSibling;
    return node?.textContent ?? 'Screenshot';
  });
  let current = 0;
  let image = null;
  // True from the history entry pushed on open until the popstate that leaves it.
  let pushed = false;
  // True when the last mouse gesture on the zoomed image was a drag, so the click that ends it must not zoom out.
  let dragged = false;

  const setZoom = (on, point) => {
    if (!image || on === dialog.classList.contains('is-zoomed')) return;
    // Measured before the zoomed styles lift the size limits.
    const fitted = image.getBoundingClientRect();
    dialog.classList.toggle('is-zoomed', on);
    zoomButton.textContent = on ? 'Fit to screen' : 'Zoom in';
    zoomButton.setAttribute('aria-pressed', String(on));
    if (!on) {
      image.style.width = '';
      return;
    }
    // At least the screenshot's own pixels, and at least twice the fitted size for small screenshots on wide screens.
    const width = Math.max(Number(image.getAttribute('width')), fitted.width * 2);
    image.style.width = `${width}px`;
    const zoomed = { width, height: (width * fitted.height) / fitted.width };
    const at = point ?? { x: fitted.width / 2, y: fitted.height / 2 };
    const { left, top } = zoomScroll(at, fitted, zoomed, { width: pane.clientWidth, height: pane.clientHeight });
    pane.scrollTo(left, top);
    pane.focus();
  };

  const show = (index) => {
    setZoom(false);
    current = index;
    const thumb = links[index].querySelector('img');
    image = new Image(Number(thumb.getAttribute('width')), Number(thumb.getAttribute('height')));
    image.src = links[index].getAttribute('href');
    image.alt = thumb.alt;
    image.draggable = false;
    pane.replaceChildren(image);
    pane.scrollTo(0, 0);
    title.textContent = headings[index];
    count.textContent = `Screenshot ${index + 1} of ${links.length}`;
    const text = links[index].closest('figure').querySelector('figcaption');
    caption.replaceChildren(...[...(text?.childNodes ?? [])].map((node) => node.cloneNode(true)));
  };

  const close = () => dialog.open && dialog.close();

  links.forEach((link, index) => link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    show(index);
    dialog.showModal();
    // The phone's Back gesture closes the viewer instead of leaving the page. Going back would restore the scroll
    // position of the page as it was when the viewer opened, so scrolling is left to us until we are back.
    history.scrollRestoration = 'manual';
    history.pushState(null, '');
    pushed = true;
  }));

  // Back to the screenshot last shown, which may not be the one opened.
  const returnToShot = () => {
    history.scrollRestoration = 'auto';
    links[current].focus({ preventScroll: true });
    links[current].scrollIntoView({ block: 'center' });
  };

  dialog.addEventListener('close', () => {
    setZoom(false);
    pane.replaceChildren();
    image = null;
    if (pushed) history.back();
  });
  addEventListener('popstate', () => {
    if (!pushed) return;
    pushed = false;
    close();
    returnToShot();
  });

  // A mouse drags the zoomed image; touch and trackpad already scroll the pane natively.
  pane.addEventListener('pointerdown', (event) => {
    dragged = false;
    if (event.pointerType !== 'mouse' || event.button !== 0 || !dialog.classList.contains('is-zoomed')) return;
    const start = { x: event.clientX, y: event.clientY, left: pane.scrollLeft, top: pane.scrollTop };
    const move = (to) => {
      const point = { x: to.clientX, y: to.clientY };
      dragged = dragged || isDrag(start, point);
      if (dragged) pane.scrollTo(dragScroll(start, point, start));
    };
    const end = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });

  dialog.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') close();
    else if (act === 'prev' || act === 'next') show(wrap(current, act === 'next' ? 1 : -1, links.length));
    else if (act === 'zoom') setZoom(!dialog.classList.contains('is-zoomed'));
    else if (dragged) dragged = false;
    else if (event.target === image) {
      const box = image.getBoundingClientRect();
      setZoom(!dialog.classList.contains('is-zoomed'), { x: event.clientX - box.left, y: event.clientY - box.top });
    }
  });

  dialog.addEventListener('keydown', (event) => {
    const zoomed = dialog.classList.contains('is-zoomed');
    if (event.key === '+' || event.key === '=') setZoom(true);
    else if (event.key === '-') setZoom(false);
    // Zoomed, the arrow keys scroll the focused pane natively; fitted, they change screenshot.
    else if (!zoomed && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) show(wrap(current, event.key === 'ArrowRight' ? 1 : -1, links.length));
    else return;
    event.preventDefault();
  });
}
