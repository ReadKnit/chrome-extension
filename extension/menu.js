import { h, fill } from './dom.js';

export const SEPARATOR = 'separator';

export function moveMenuFocus(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement);
  items[(at + step + items.length) % items.length].focus();
}

class Menu {
  constructor() {
    this.element = h('div.context-menu', { role: 'menu', hidden: true, onkeydown: moveMenuFocus });
    document.body.append(this.element);
    document.addEventListener('mousedown', (event) => !this.element.contains(event.target) && !event.target.closest('.tour') && this.close());
    document.addEventListener('keydown', (event) => event.key === 'Escape' && this.close());
    window.addEventListener('blur', () => this.close());
    window.addEventListener('resize', () => this.close());
    document.addEventListener('wheel', (event) => !this.element.contains(event.target) && !event.target.closest('.tour') && this.close(), { passive: true });
  }

  get isOpen() {
    return !this.element.hidden;
  }

  open(items, { name = 'Menu', x = 0, y = 0 } = {}) {
    this.close();
    this.element.setAttribute('aria-label', name);
    fill(this.element, items.map((item) => (item === SEPARATOR ? h('hr') : h(`button${item.destructive ? '.destructive' : ''}`, {
      type: 'button',
      role: 'menuitem', 'data-action': item.action,
      disabled: Boolean(item.disabled),
      title: item.title ?? null,
      onclick: () => {
        this.close();
        item.act();
      },
    }, item.label))));
    this.element.hidden = false;
    const { width, height } = this.element.getBoundingClientRect();
    Object.assign(this.element.style, {
      left: `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`,
      top: `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`,
    });
    this.items()[0]?.focus();
  }

  close() {
    this.element.hidden = true;
  }

  items() {
    return [...this.element.querySelectorAll('button:not(:disabled)')];
  }
}

export const menu = new Menu();
