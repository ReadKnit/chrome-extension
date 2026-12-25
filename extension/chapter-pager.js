import { h, shortcutsBlocked } from './dom.js';
import { ICONS } from './icons.js';

function arrow(label, direction, icon) {
  const title = h('span.destination');
  const hint = h('span.pager-hint', { 'aria-hidden': 'true' }, title);
  const button = h('button', {
    type: 'button', innerHTML: icon, 'aria-label': label,
    'data-shortcut': direction === 'Left' ? '⌘←' : '⌘→',
    'aria-keyshortcuts': `Meta+Arrow${direction}`,
  }, hint);
  return { button, title };
}

export class ChapterPager {
  constructor(reader, navigate, signal) {
    this.previous = arrow('Previous chapter', 'Left', ICONS.back);
    this.next = arrow('Next chapter', 'Right', ICONS.forward);
    this.position = h('span.pager-position', { 'aria-live': 'polite' });
    this.percent = h('span.pager-percent', { 'aria-hidden': 'true', title: 'Book progress' });
    this.element = h('nav.chapter-pager', { 'aria-label': 'Chapter navigation', hidden: true },
      h('div.pager-controls', this.previous.button, this.position, this.percent, this.next.button));
    reader.append(this.element);
    this.navigate = navigate;
    this.watchPointer(reader, signal);
    this.element.addEventListener('pointerleave', () => this.reveal());
    this.element.addEventListener('wheel', event => {
      if (event.ctrlKey || event.metaKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return;
      reader.querySelector('iframe.preview')?.contentWindow.scrollBy(0, event.deltaY);
    }, { passive: true });
    document.addEventListener('keydown', event => {
      this.shortcut(event);
    }, { signal });
    signal.addEventListener('abort', () => clearTimeout(this.timer), { once: true });
  }

  watchPointer(target, signal) {
    target.addEventListener('pointermove', event => {
      if (!event.buttons) this.reveal();
    }, { signal });
    target.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch') this.reveal();
    }, { signal });
  }

  shortcut(event) {
    if (event.defaultPrevented || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey ||
        event.isComposing || event.target.isContentEditable || event.target.closest('input, textarea, select') ||
        shortcutsBlocked()) return;
    const arrow = event.key === 'ArrowLeft' ? this.previous : event.key === 'ArrowRight' ? this.next : null;
    if (!arrow || this.element.hidden) return;
    event.preventDefault();
    if (!event.repeat && !arrow.button.disabled) arrow.button.click();
  }

  reveal() {
    if (this.element.hidden) return;
    this.element.classList.add('visible');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.element.classList.remove('visible'), 1600);
  }

  update(rows, index) {
    this.element.hidden = rows.length < 2 || index < 0;
    if (this.element.hidden) return;
    this.position.replaceChildren(h('strong', String(index + 1)), h('span', '/'), String(rows.length));
    for (const [{ button, title }, offset] of [[this.previous, -1], [this.next, 1]]) {
      const chapter = rows[index + offset]?.chapter;
      button.disabled = !chapter;
      title.textContent = chapter?.title ?? '';
      button.ariaDescription = chapter?.title ?? null;
      button.onclick = chapter ? () => this.navigate(chapter.display_order) : null;
    }
    this.reveal();
  }
}
