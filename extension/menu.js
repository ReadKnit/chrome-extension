import { h, fill } from './dom.js';

export const SEPARATOR = 'separator';

export function moveMenuFocus(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')].filter(button => button.offsetHeight);
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement);
  items[(at + step + items.length) % items.length].focus();
}

class Menu {
  constructor() {
    this.element = h('div.context-menu', { role: 'menu', hidden: true, onkeydown: moveMenuFocus });
    document.body.append(this.element);
    const outside = (event) => !this.element.contains(event.target) && !event.target.closest('.tour') && this.close();
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', (event) => event.key === 'Escape' && this.close());
    window.addEventListener('blur', () => this.close());
    window.addEventListener('resize', () => this.close());
    document.addEventListener('wheel', outside, { passive: true });
  }

  get isOpen() {
    return !this.element.hidden;
  }

  open(items, { name = 'Menu', x = 0, y = 0 } = {}) {
    this.close();
    this.element.setAttribute('aria-label', name);
    const render = item => {
      if (item === SEPARATOR) return h('hr');
      const button = h(`button${item.destructive ? '.destructive' : ''}`, {
        type: 'button', role: 'menuitem', 'data-action': item.action, 'data-key': item.shortcut,
        disabled: Boolean(item.disabled), title: item.title,
      }, item.icon && h('span.menu-icon', { innerHTML: item.icon }), item.label);
      if (!item.children) {
        button.onclick = () => {
          this.close();
          item.act();
        };
        return button;
      }
      const group = h('div.menu-choices', { role: 'group', 'aria-label': item.label, hidden: true }, item.children.map(render));
      button.ariaExpanded = 'false';
      button.onclick = () => {
        group.hidden = !group.hidden;
        button.ariaExpanded = String(!group.hidden);
        this.position(x, y);
      };
      button.onkeydown = event => {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        if (group.hidden) button.click();
        group.querySelector('button:enabled')?.focus();
      };
      group.onkeydown = event => {
        if (event.key !== 'ArrowLeft') return;
        event.preventDefault();
        button.click();
        button.focus();
      };
      return [button, group];
    };
    fill(this.element, items.map(render));
    this.element.hidden = false;
    this.position(x, y);
    this.items()[0]?.focus();
  }

  position(x, y) {
    const { width, height } = this.element.getBoundingClientRect();
    Object.assign(this.element.style, {
      left: `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`,
      top: `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`,
    });
  }

  close() {
    this.element.hidden = true;
  }

  items() {
    return [...this.element.querySelectorAll('button:not(:disabled)')];
  }
}

export const menu = new Menu();
