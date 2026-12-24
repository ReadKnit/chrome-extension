import { h, fill } from './dom.js';
import { ICONS, svg } from './icons.js';
import { demonstrateDrag } from './tour-drag.js';

const key = 'readknit.tour';
let active;

export async function welcomeTour() {
  if (localStorage.getItem(key) === null) localStorage.setItem(key, 'on');
  // During an unpacked upgrade Chrome can run the previous install listener
  // before activating the worker that records welcomeShown.
  else if (!history.state && !(await chrome.storage.local.get('welcomeShown')).welcomeShown) window.close();
}

export function resetTour() {
  active?.close();
  for (const name of Object.keys(localStorage)) {
    if (name === key || name.startsWith(key + '.')) localStorage.removeItem(name);
  }
  localStorage.setItem(key, 'on');
}

function available(name) {
  return !active && localStorage.getItem(key) === 'on' && !localStorage.getItem(key + '.' + name);
}

export function prepareReader() {
  return available('reader');
}

export function closeTour(name) {
  if (active?.name === name) active.close();
}

function dismiss() {
  localStorage.setItem(key, 'off');
  active?.close();
}

function finish() {
  const toast = h('aside.tour-toast', { popover: 'manual', role: 'status' },
    h('span.tool-icon', { innerHTML: ICONS.check }), 'Tour complete',
    h('button', { type: 'button', onclick: remove }, 'End'));
  const timer = setTimeout(remove, 6000);
  function remove() {
    clearTimeout(timer);
    toast.remove();
  }
  document.body.append(toast);
  toast.showPopover();
}

// A single top-layer popover keeps the spotlight above native popovers and
// the card above the spotlight. Neither the mask nor the animation traps input.
function illuminate(canvas, targets) {
  const scale = devicePixelRatio;
  const width = Math.ceil(innerWidth * scale);
  const height = Math.ceil(innerHeight * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.globalCompositeOperation = 'copy';
  ctx.fillStyle = 'rgba(5,7,15,.57)';
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'black';
  for (const target of targets) {
    const box = target.getBoundingClientRect();
    ctx.beginPath();
    ctx.roundRect(box.x - 4, box.y - 4, box.width + 8, box.height + 8, 9);
    ctx.fill();
  }
}

function place(card, target, space, anchor) {
  const box = target.getBoundingClientRect();
  const hit = (target.querySelector('.chapters-button') ?? target).getBoundingClientRect();
  const x = hit.left + hit.width / 2;
  const y = hit.top + hit.height / 2;
  const { width, height } = card.getBoundingClientRect();
  const clamp = (n, max) => Math.max(8, Math.min(n, max - 8));
  let left = clamp(x - width / 2, innerWidth - width);
  let top = box.bottom + 12;
  let side = 'below';
  if (anchor && innerWidth <= 650) {
    const row = anchor.closest('.book-row').getBoundingClientRect();
    left = clamp(row.right - width, innerWidth - width);
    top = row.bottom + 10;
  } else if (space?.isConnected) {
    const slot = space.getBoundingClientRect();
    left = clamp(slot.right - width, innerWidth - width);
    top = slot.top + 10;
  } else if (anchor && innerWidth > 650) {
    const origin = anchor.getBoundingClientRect();
    left = clamp(origin.right + 16, innerWidth - width);
    top = clamp(origin.top, innerHeight - height);
    side = 'right';
  } else if (target.closest('.contents') && box.right + width + 20 < innerWidth) {
    left = box.right + 10;
    top = clamp(box.top, innerHeight - height);
    side = 'right';
  }
  if (top + height > innerHeight - 6 && side === 'below') {
    top = box.top - height - 12;
    side = 'above';
  }
  card.dataset.side = side;
  card.style.left = left + 'px';
  card.style.top = Math.max(6, top) + 'px';
  card.style.setProperty('--pointer-x', clamp(x - left - 5, width - 10) + 'px');
  card.style.setProperty('--pointer-y', clamp(y - top - 5, height - 10) + 'px');
}

const arrow = svg('<path d="M2 8h12M9 3l5 5-5 5"/>');
const cross = svg('<path d="M3 3l10 10M3 13 13 3"/>');
const clicked = (el, target) => target.contains(el);

function tour(name, steps) {
  const card = h('aside.tour', { 'aria-label': 'ReadKnit tour' });
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const layer = h('div.tour-layer', { popover: 'manual' }, canvas, card);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const resize = new ResizeObserver(position);
  let index = 0;
  let target, space, demo, pending, frame;
  const step = () => steps[index];

  function position() {
    if (!layer.isConnected || signal.aborted) return;
    if (!target.getClientRects().length) {
      if (!pending) close();
      return;
    }
    if (space) space.style.height = card.offsetHeight + 10 + 'px';
    place(card, target, space, step().anchor?.());
    illuminate(canvas, [target, ...(demo ? [demo.heading] : [])]);
    demo?.position();
  }

  function clear() {
    cancelAnimationFrame(frame);
    resize.disconnect();
    layer.remove();
    space?.remove();
    space = null;
    demo?.remove();
    demo = null;
    target?.classList.remove('tour-target');
  }

  function close() {
    if (signal.aborted) return;
    lifetime.abort();
    clear();
    active = null;
  }

  function advance(delta) {
    if (signal.aborted || pending) return;
    const focus = card.contains(document.activeElement) && document.activeElement.matches(':focus-visible');
    clear();
    // Leaving a step can synchronously redraw the sidebar and call show().
    pending = true;
    step().leave?.(delta);
    pending = false;
    index += delta;
    if (index < 0 || index === steps.length) {
      close();
      if (index === steps.length) finish();
      return;
    }
    show();
    if (focus) card.querySelector('.tour-next')?.focus({ preventScroll: true });
  }

  function show() {
    if (signal.aborted || pending) return;
    const next = step().target();
    if (!next) return close();
    if (next === target && layer.isConnected) return position();
    clear();
    target = next;
    target.classList.add('tour-target');
    const button = (cls, title, icon, onclick) => h('button.' + cls, {
      type: 'button', title, 'aria-label': title, innerHTML: icon, onclick,
    });
    fill(card,
      h('div', { role: 'status' }, h('span.meta', (index + 1) + '/' + steps.length), ' ', step().text),
      h('div.tour-actions', button('tour-skip', 'Dismiss tour', cross, dismiss), h('span.spacer'),
        index ? button('tour-prev', 'Back', arrow, () => advance(-1)) : null,
        button('tour-next', 'Skip step', arrow, () => advance(1))));
    const after = step().after?.(target);
    if (after) {
      space = h('div.tour-space', { 'aria-hidden': 'true' });
      after.after(space);
    }
    document.body.append(layer);
    layer.showPopover();
    if (space) space.style.height = card.offsetHeight + 10 + 'px';
    if (target.closest('.book-list')) {
      (space ?? target).scrollIntoView({ block: 'nearest' });
    }
    demo = step().demo?.(layer, target);
    resize.observe(card);
    resize.observe(target);
    position();
    // Track the sidebar and header while they slide into place.
    const until = performance.now() + 350;
    function follow() {
      position();
      if (layer.isConnected && performance.now() < until) frame = requestAnimationFrame(follow);
    }
    if (document.getAnimations().some(animation => animation instanceof CSSTransition)) {
      frame = requestAnimationFrame(follow);
    }
  }

  active = { name, close, show, advance };
  localStorage.setItem(key + '.' + name, 'seen');
  window.addEventListener('resize', () => {
    if (step().anchor) {
      clear();
      show();
    } else position();
  }, { signal });
  window.addEventListener('pagehide', close, { signal });
  document.addEventListener('transitionend', position, { signal });
  document.addEventListener('scroll', position, { capture: true, signal });
  window.addEventListener('storage', event => {
    if (event.key === key && event.newValue !== 'on') close();
  }, { signal });
  document.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    } else if (card.contains(event.target) && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'ArrowRight') advance(1);
      else if (index) advance(-1);
    }
  }, { signal, capture: true });
  document.addEventListener('click', event => {
    if (!layer.isConnected || card.contains(event.target) || !step().accept?.(event.target, target)) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      advance(1);
    });
  }, { signal, capture: true });
  show();
}

export async function readerTour(book) {
  if (!prepareReader()) return;
  // Wait for the toolbar to settle as the welcome screen folds away.
  const moving = document.querySelector('#sidebar').getAnimations();
  await Promise.allSettled(moving.map(animation => animation.finished));
  if (prepareReader() && book.element.isConnected && !book.contents.hidden) startReader(book);
}

function startReader(book) {
  const page = book.navigation.steps;
  const actions = () => page.bookList.querySelector('.book-actions');
  tour('reader', [
    {
      target: () => book.settingsButton, accept: clicked,
      text: 'Opens the settings for MCP, content and plugin updates.',
    },
    {
      target: () => book.toolsButton, accept: clicked,
      text: 'Use Reading Tools to change the font, theme and layout.',
      leave: () => book.tools.element.hidePopover(),
    },
    {
      target: () => book.speakButton, accept: clicked,
      text: 'Use Speak to listen to the book and choose a voice and speed.',
    },
    {
      target: () => book.chaptersButton, accept: clicked,
      text: 'Open the table of contents to jump to a chapter or heading.',
      leave: delta => {
        book.closeContents();
        if (delta > 0 && page.folded) page.fold(false);
      },
    },
    {
      target: actions, anchor: actions, accept: clicked,
      text: 'Hover over a book to select its checkbox. Click … or right-click the book to open its menu.',
    },
    {
      target: () => page.selectionActions, accept: clicked,
      text: 'Select books with the checkboxes, then export, move or delete them together here.',
    },
    {
      target: () => page.sortButtons, accept: clicked,
      text: 'Sort by date added or title. Click again to reverse the order, then once more to turn sorting off.',
    },
  ]);
}

export function refreshTour() {
  active?.show();
}

export function collectionTour(page, name) {
  if (localStorage.getItem(key + '.drag')) return;
  if (page.state.books.length <= 2 || localStorage.getItem(key) === 'off') {
    localStorage.setItem(key + '.drag', 'seen');
    return;
  }
  closeTour('reader');
  let heading;
  tour('drag', [{
    target: () => {
      heading = [...page.bookList.querySelectorAll('.collection')].find(item => item.title === name);
      if (!heading) return;
      const rows = [...page.bookList.querySelectorAll('.book-row')];
      return rows.find(row => page.collectionOf(Number(row.dataset.book)) !== name) ?? rows[0];
    },
    after: row => row,
    text: 'Drag a book onto a collection to add it. Right-click the collection for more actions or double-click its name to rename it.',
    demo: (layer, row) => demonstrateDrag(layer, row, heading, () => active?.advance(1)),
  }]);
}
