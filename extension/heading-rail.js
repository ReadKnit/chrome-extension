import { h, fill } from './dom.js';
import { engineApart } from './messages.js';

function outline(headings) {
  const roots = [];
  const path = [];
  headings.forEach(({ level, title }, index) => {
    if (!title) return;
    while (path.length && path.at(-1).level >= level) path.pop();
    const node = { level, title, index, children: [] };
    (path.at(-1)?.children ?? roots).push(node);
    path.push(node);
  });
  return roots;
}

export class HeadingRail {
  constructor(view) {
    this.view = view;
    this.pages = new Map();
    this.closed = new Set();
    this.expansion = new Map();
    this.targets = [];
  }

  reset() {
    this.pages.clear();
    this.targets = [];
    this.hintRow = null;
    this.active = -1;
    this.expansion.clear();
    this.closed.clear();
  }

  loaded(order, headings, document) {
    this.targets = [...document.querySelectorAll('h1:not(.title_head),h2,h3,h4,h5,h6')];
    this.active = -1;
    this.pages.set(order, outline(headings));
    // Closing an expanded list will render the new compact rows in closeContents.
    this.track();
    if (this.view.railExit && this.view.contents.classList.contains('expanded')) return;
    this.render();
    if (!this.view.browsingRail) this.view.centerChapter();
  }

  track() {
    if (!this.targets.length || this.view.preview.dataset.chapter !== String(this.view.selected)) return;
    const doc = this.targets[0].ownerDocument;
    const top = parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).scrollPaddingTop) || 0;
    let lo = 0, hi = this.targets.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.targets[mid].getBoundingClientRect().top <= top + 2) lo = mid + 1;
      else hi = mid;
    }
    // The last few headings may all scroll to the same bottom position.
    const page = doc.scrollingElement;
    const jump = this.view.place.heading;
    const atEnd = page.scrollTop + page.clientHeight >= page.scrollHeight - 1;
    const active = atEnd && this.targets[jump]?.getBoundingClientRect().top >= top - 2 ? jump : lo - 1;
    if (this.active === active) return;
    this.active = active;
    this.highlight();
  }

  highlight() {
    const list = this.view.chapterRows;
    list.querySelector('.rail-heading[aria-current]')?.removeAttribute('aria-current');
    list.querySelector(`.rail-heading[data-order="${this.view.selected}"][data-heading="${this.active}"]`)
      ?.setAttribute('aria-current', 'location');
  }

  async read(order) {
    if (this.pages.has(order)) return this.pages.get(order);
    const pending = engineApart('headings', { id: this.view.id, order }).then(outline).catch(() => null);
    this.pages.set(order, pending);
    const nodes = await pending;
    if (this.pages.get(order) === pending) {
      if (nodes) this.pages.set(order, nodes);
      else this.pages.delete(order);
    }
    return nodes;
  }

  disclosure(title, expanded, toggle) {
    return h('button.rail-toggle', {
      type: 'button', 'aria-label': `${expanded ? 'Collapse' : 'Expand'} ${title}`,
      'aria-expanded': String(expanded), onclick: toggle,
    });
  }

  rows(order, nodes, expanded, depth = 1) {
    return nodes.flatMap(({ title, index, children }) => {
      const key = `${order}:${index}`;
      const shown = !expanded || !this.closed.has(key);
      const button = h('button.rail-heading', {
        type: 'button', tabIndex: -1, 'data-order': order, 'data-heading': index,
        style: { paddingInlineStart: expanded ? `${30 + depth * 14}px` : '10px' },
        onpointerenter: (e) => this.view.showChapterHint(e.currentTarget),
        onfocus: (e) => this.view.showChapterHint(e.currentTarget),
        onclick: () => this.view.select(order, index),
      }, h('span.rail-title', title));
      button.classList.toggle('deep', depth > 1);
      const result = [button];
      if (children.length && expanded) {
        const toggle = this.disclosure(title, shown, () => {
          if (shown) this.closed.add(key);
          else this.closed.delete(key);
          this.render();
          this.view.chapterRows.querySelector(`[data-order="${order}"][data-heading="${index}"] + .rail-toggle`)?.focus();
        });
        toggle.style.marginLeft = `${depth * 14}px`;
        result.push(toggle);
      }
      if (shown) result.push(...this.rows(order, children, expanded, depth + 1));
      return result;
    });
  }

  render() {
    const { contents, chapterRows, selected } = this.view;
    const expanded = contents.classList.contains('expanded');
    for (const item of chapterRows.querySelectorAll('.rail-heading, .rail-toggle')) item.remove();
    // Match the compact rail at the current size, even after resizing a loaded page.
    const showCurrent = this.view.reader.clientHeight >= 320;
    for (const row of chapterRows.querySelectorAll(expanded ? '.chapter' : '.chapter.selected')) {
      const order = Number(row.dataset.order);
      const nodes = this.pages.get(order);
      const ready = Array.isArray(nodes);
      const shown = expanded ? this.expansion.get(order) ?? (order === selected && showCurrent) : order === selected;
      const items = [];
      if (expanded && !row.matches('.failed, .pending') && (!ready || nodes.length)) {
        items.push(this.disclosure(row.textContent, shown, async () => {
          if (shown) this.expansion.set(order, false);
          else {
            const result = await this.read(order);
            if (!row.isConnected || !contents.classList.contains('expanded')) return;
            if (!result) return this.view.show('Couldn’t load headings.', true);
            if (result.length) this.expansion.set(order, true);
          }
          this.render();
          row.focus({ preventScroll: true });
        }));
      }
      if (shown && ready) items.push(...this.rows(order, nodes, expanded));
      row.after(...items);
    }
    this.highlight();
  }

  async preview(row) {
    const { chapterHint, reader } = this.view;
    const order = Number(row.dataset.order);
    const nodes = await this.read(order);
    if (this.hintRow !== row || chapterHint.hidden || !row.isConnected) return;
    if (!nodes?.length) {
      chapterHint.classList.remove('previewable');
      return;
    }
    const entry = ({ title, index, children }) => {
      const button = h('button', { type: 'button', onclick: () => this.view.select(order, index) }, title);
      if (!children.length) return button;
      const group = h('div.hint-group', children.map(entry));
      const toggle = this.disclosure(title, true, () => {
        group.hidden = !group.hidden;
        toggle.setAttribute('aria-expanded', String(!group.hidden));
        toggle.ariaLabel = `${group.hidden ? 'Expand' : 'Collapse'} ${title}`;
      });
      return [h('div.hint-parent', toggle, button), group];
    };
    const bounds = chapterHint.getBoundingClientRect();
    const bottom = reader.getBoundingClientRect().bottom - 8;
    const top = Math.min(bounds.top, bottom - 110);
    const list = h('div.hint-headings', nodes.map(entry));
    chapterHint.style.top = `${top - this.view.contents.getBoundingClientRect().top}px`;
    chapterHint.classList.add('show-headings');
    chapterHint.style.maxHeight = `${bottom - top}px`;
    fill(chapterHint, h('button.hint-title', { type: 'button', onclick: () => this.view.select(order) }, row.textContent), list);
  }
}
