// Helpers for building the screens. `h('button.primary', {onclick}, 'Fetch')`
// creates an element with its classes, properties and children. The
// properties may be omitted (`h('div.row', child, child)`). `sheet` creates
// a dialog, and `info` creates a mark that explains the control next to it.

export function h(tag, properties = {}, ...children) {
  if (properties instanceof Node || typeof properties === 'string' || Array.isArray(properties)) {
    children.unshift(properties);
    properties = {};
  }
  const [name, ...classes] = tag.split('.');
  const element = document.createElement(name || 'div');
  element.classList.add(...classes.filter(Boolean));
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key.startsWith('on')) {
      element.addEventListener(key.slice(2), value);
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(element.style, value);
    } else if (key in element && !key.startsWith('data') && key !== 'list') {
      element[key] = value;
    } else {
      element.setAttribute(key, value === true ? '' : value);
    }
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** Replaces the children of `element`. */
export function fill(element, ...children) {
  element.replaceChildren(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** Returns a count with its noun: "1 chapter", "3 chapters". */
export const count = (n, name) => `${n} ${name}${n === 1 ? '' : 's'}`;

/** Returns a "!" mark that shows `text` while it is hovered or focused. The
 * text explains what the control next to it does, for users who want more
 * than its label. */
export function info(text) {
  return h('span.info', { tabIndex: 0, role: 'img', 'aria-label': text }, '!');
}

const tip = h('div.tip', { role: 'tooltip', hidden: true });

/** Shows the explanation of `mark` below it, or above it when there is no
 * room below, and keeps it within the window. */
function explain(mark) {
  tip.textContent = mark.getAttribute('aria-label');
  tip.hidden = false;
  (mark.closest('dialog') ?? document.body).append(tip);
  const at = mark.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const left = Math.max(8, Math.min(at.left + at.width / 2 - width / 2, window.innerWidth - width - 8));
  const under = at.bottom + 6 + height <= window.innerHeight || at.top - 6 - height < 0;
  Object.assign(tip.style, { left: `${left}px`, top: `${under ? at.bottom + 6 : at.top - 6 - height}px` });
}
const marked = (event) => (event.target instanceof Element ? event.target.closest('.info') : null);
for (const shows of ['mouseover', 'focusin']) {
  document.addEventListener(shows, (event) => marked(event) && explain(marked(event)));
}
for (const hides of ['mouseout', 'focusout']) {
  document.addEventListener(hides, (event) => { tip.hidden ||= Boolean(marked(event)); });
}

/** Creates a dialog that is closed by its buttons, by Escape, or by a click
 * outside it (on its backdrop). `done(value)` closes it and resolves the
 * promise that `show()` returns with `value`. */
export function sheet(className, ...children) {
  let settle;
  const closed = new Promise((resolve) => { settle = resolve; });
  const dialog = h(`dialog.${className}`, {
    closedBy: 'any',
    oncancel: (event) => {
      event.preventDefault();
      done(null);
    },
  }, ...children);
  const done = (value) => {
    dialog.close();
    dialog.remove();
    settle(value);
  };
  const show = () => {
    document.body.append(dialog);
    dialog.showModal();
    return closed;
  };
  return { dialog, done, show };
}
