const nodes = (children) => children.flat(Infinity).filter((child) => child != null && child !== false);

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
      for (const [prop, propValue] of Object.entries(value)) {
        if (prop.startsWith('--')) element.style.setProperty(prop, propValue);
        else element.style[prop] = propValue;
      }
    } else if (key in element && !key.startsWith('data') && key !== 'list') {
      element[key] = value;
    } else {
      element.setAttribute(key, value === true ? '' : value);
    }
  }
  element.append(...nodes(children));
  return element;
}

export function fill(element, ...children) {
  element.replaceChildren(...nodes(children));
  return element;
}

export const count = (n, name) => `${n} ${name}${n === 1 ? '' : 's'}`;

// The tour and its completion notice use the top layer but leave controls live.
export function shortcutsBlocked() {
  return Boolean(document.querySelector('dialog[open], :popover-open:not(.tour-layer, .tour-toast)'));
}

export function setProgress(bar, fraction) {
  if (fraction == null) bar.removeAttribute('value');
  else bar.value = fraction;
}

export function info(text) {
  return h('span.info', { tabIndex: 0, role: 'img', 'aria-label': text }, '!');
}

const tip = h('div.tip', { role: 'tooltip', hidden: true });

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
