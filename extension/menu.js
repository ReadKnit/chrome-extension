// Shared context menu for right-clicked items. Only one menu stays open at a
// time; it closes on clicks outside, Escape, window blur (such as clicking
// inside the preview iframe), scrolling, or resizing. Arrow Up/Down navigate items.

import { h, fill } from './dom.js';

/** Menu item shape: `{ label, act, disabled, title, destructive }`.
 * Insert `SEPARATOR` between groups of items. */
export const SEPARATOR = 'separator';

class Menu {
  constructor() {
    this.element = h('div.context-menu', { role: 'menu', hidden: true, onkeydown: (event) => this.keydown(event) });
    document.body.append(this.element);
    document.addEventListener('mousedown', (event) => !this.element.contains(event.target) && this.close());
    document.addEventListener('keydown', (event) => event.key === 'Escape' && this.close());
    window.addEventListener('blur', () => this.close());
    window.addEventListener('resize', () => this.close());
    document.addEventListener('wheel', (event) => !this.element.contains(event.target) && this.close(), { passive: true });
  }

  get isOpen() {
    return !this.element.hidden;
  }

  /** Opens the menu with `items` and accessible label `name` at `(x, y)`. */
  open(items, { name = 'Menu', x = 0, y = 0 } = {}) {
    this.close();
    this.element.setAttribute('aria-label', name);
    fill(this.element, items.map((item) => (item === SEPARATOR ? h('hr') : h(`button${item.destructive ? '.destructive' : ''}`, {
      type: 'button',
      role: 'menuitem',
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

  keydown(event) {
    const items = this.items();
    const at = items.indexOf(document.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && items.length) {
      event.preventDefault();
      items[(at + step + items.length) % items.length].focus();
    }
  }
}

/** Shared page context menu instance. */
export const menu = new Menu();
