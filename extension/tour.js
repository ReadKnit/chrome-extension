import { h, fill, shortcutsBlocked } from './dom.js';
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
    h('button', { type: 'button', onclick: remove }, 'Dismiss'));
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

function place(card, target, space, bookRow) {
  const box = target.getBoundingClientRect();
  const hit = (target.querySelector('.chapters-button') ?? target).getBoundingClientRect();
  const x = hit.left + hit.width / 2;
  const y = hit.top + hit.height / 2;
  const { width, height } = card.getBoundingClientRect();
  const clamp = (n, max) => Math.max(8, Math.min(n, max - 8));
  let left = clamp(x - width / 2, innerWidth - width);
  let top = box.bottom + 12;
  let side = 'below';
  if (bookRow && innerWidth <= 650) {
    left = clamp(box.right - width, innerWidth - width);
    top = box.bottom + 10;
  } else if (space?.isConnected) {
    const slot = space.getBoundingClientRect();
    left = clamp(slot.right - width, innerWidth - width);
    top = slot.top + 10;
  } else if (bookRow) {
    left = clamp(box.right + 16, innerWidth - width);
    top = clamp(box.top, innerHeight - height);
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
  // Keep the controls visible even before the next resize event is delivered.
  card.style.left = `clamp(8px, ${left}px, 100vw - ${width + 8}px)`;
  card.style.top = Math.max(6, top) + 'px';
  card.style.setProperty('--pointer-x', clamp(x - left - 5, width - 10) + 'px');
  card.style.setProperty('--pointer-y', clamp(y - top - 5, height - 10) + 'px');
}

const arrow = svg('<path d="M2 8h12M9 3l5 5-5 5"/>');
const cross = svg('<path d="M3 3l10 10M3 13 13 3"/>');
const clicked = (el, target) => target.contains(el);
const clickedButton = (el, target) => target.contains(el) && el.closest('button:enabled');

function tour(name, steps, onClose) {
  const card = h('aside.tour', { 'aria-label': 'ReadKnit tour' });
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const layer = h('div.tour-layer', { popover: 'manual' }, canvas, card);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const resize = new ResizeObserver(position);
  let index = 0;
  let target, space, demo, pending, frame;
  const step = () => steps[index];
  const handlesArrows = el => card.contains(el) || (step().bookRow && el === target);

  function position() {
    if (!layer.isConnected || signal.aborted) return;
    if (!target.getClientRects().length) {
      if (!pending) close();
      return;
    }
    if (space) space.style.height = card.offsetHeight + 10 + 'px';
    place(card, target, space, step().bookRow);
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
    onClose?.();
  }

  async function advance(delta) {
    if (signal.aborted || pending) return;
    const focus = handlesArrows(document.activeElement) && document.activeElement.matches(':focus-visible');
    clear();
    // Leaving a step can synchronously redraw the sidebar and call show().
    pending = true;
    const leaving = step().leave?.(delta);
    if (leaving) await leaving;
    if (signal.aborted) return;
    pending = false;
    index += delta;
    if (index < 0 || index === steps.length) {
      close();
      if (index === steps.length) finish();
      return;
    }
    show();
    if (focus && !step().bookRow) card.querySelector('.tour-next')?.focus({ preventScroll: true });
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
    const last = index === steps.length - 1;
    fill(card,
      h('div', { role: 'status' }, h('span.meta', (index + 1) + '/' + steps.length), ' ', step().text),
      h('div.tour-actions', button('tour-skip', 'Dismiss tour', cross, dismiss), h('span.spacer'),
        index ? button('tour-prev', 'Back', arrow, () => advance(-1)) : null,
        button('tour-next', last ? 'Finish tour' : 'Next', last ? ICONS.check : arrow, () => advance(1))));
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
    if (step().bookRow) target.focus({ preventScroll: true });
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
  window.addEventListener('resize', position, { signal });
  document.addEventListener('focusin', event => {
    if (step().bookRow && event.target.matches('.book-row') && target !== event.target) show();
  }, { signal });
  window.addEventListener('pagehide', close, { signal });
  document.addEventListener('transitionend', position, { signal });
  // A panel is part of its step. Let the reader use it before moving on.
  document.addEventListener('toggle', event => {
    if (event.target === step().panel && event.newState === 'closed') advance(1);
  }, { signal, capture: true });
  document.addEventListener('scroll', position, { capture: true, signal });
  window.addEventListener('storage', event => {
    if (event.key === key && event.newValue !== 'on') close();
  }, { signal });
  document.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape') {
      if (shortcutsBlocked() || event.target.closest('input, [role="menu"]') ||
          document.querySelector('.contents.expanded, .book-list:is(.picking, .rearranging)')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    } else if (handlesArrows(event.target) && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'ArrowRight') advance(1);
      else if (index) advance(-1);
    }
  }, { signal, capture: true });
  document.addEventListener('click', event => {
    if (!layer.isConnected || card.contains(event.target) || !step().accept?.(event.target, target)) return;
    pending = true;
    function proceed() {
      pending = false;
      advance(1);
    }
    // Let a dialog opened by the control restore focus before the next tip.
    setTimeout(() => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) dialog.addEventListener('close', proceed, { once: true, signal });
      else proceed();
    });
  }, { signal, capture: true });
  show();
}

function sidebarSettled() {
  const moving = document.querySelector('#sidebar').getAnimations();
  return Promise.allSettled(moving.map(animation => animation.finished));
}

export async function readerTour(book) {
  if (!prepareReader()) return;
  await sidebarSettled();
  if (prepareReader() && book.element.isConnected && !book.contents.hidden) startReader(book);
}

function startReader(book) {
  const page = book.navigation.steps;
  const mac = navigator.platform.startsWith('Mac');
  const row = () => page.bookList.querySelector('.book-row:focus') ??
    page.bookList.querySelector('.book-row.selected') ?? page.bookList.querySelector('.book-row');
  const pager = {
    target: () => book.pager.element, accept: clickedButton,
    text: 'Scroll or move the pointer to see your chapter and progress. Hover over an arrow for the title, then click to jump.' +
      (mac ? ' Hold ⌘ to see shortcuts.' : ''),
  };
  tour('reader', [
    {
      target: () => book.settingsButton, accept: clicked,
      text: 'Welcome to the reader. Try each highlighted control or use the arrows to look around. Settings is where you manage updates and MCP.',
    },
    {
      target: () => book.toolsButton, panel: book.tools.element,
      text: 'Use Reading Tools to change the font, theme and layout.',
    },
    {
      target: () => book.speakButton, accept: clicked,
      text: 'Use Speak to listen to the book and choose a voice and speed.',
    },
    {
      target: () => book.modeButtons, accept: clickedButton,
      text: 'Continuous lets you scroll across chapters. Single page stops at each chapter break. Scroll up to bring the top bar back.',
    },
    ...(book.pager.element.hidden ? [] : [pager]),
    {
      target: () => book.chaptersButton, panel: book.contents,
      text: 'Open the table of contents to jump to a chapter or heading.',
      leave: delta => {
        if (delta > 0 && page.folded) {
          page.fold(false, { remember: false });
          return sidebarSettled();
        }
      },
    },
    {
      target: () => page.quickKey, accept: clicked,
      text: `Press ${mac ? '⌘K' : 'Ctrl+K'} for Quick access. Reopen a recent page or search your library. Use ↑ and ↓ to choose a result and Enter to open it.`,
    },
    {
      target: row, bookRow: true, accept: clicked,
      text: `Use ↑ or ↓ to select a book and Enter to open it. Hold Shift to extend the selection. ${mac ? '⌘' : 'Ctrl'}-click to toggle books or press ${mac ? '⌘A' : 'Ctrl+A'} to select all. Right-click for actions.`,
    },
    {
      target: () => page.rearrange, accept: clicked,
      text: 'Rearrange shows drag handles. Drag books into order or onto a collection. Click to select books, then use the folder-plus button to group them.',
    },
    {
      target: () => page.selectionButton.hidden ? page.sortButtons : page.selectionButton, accept: clickedButton,
      get text() {
        return page.selectionButton.hidden
          ? 'Sort by date added or title. Click again to reverse the order, then once more to turn sorting off.'
          : 'Click the selection count to move or export books together. Press Esc to clear the selection and see the sort buttons.';
      },
    },
  ], () => page.finishTour());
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
