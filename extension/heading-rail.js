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
    this.visible?.disconnect();
    this.visible = null;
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
    if (!this.view.browsingRail && !this.view.contents.classList.contains('expanded')) {
      this.view.centerChapter();
    }
  }

  highlight() {
    const list = this.view.chapterRows;
    list.querySelector('.rail-heading[aria-current]')?.removeAttribute('aria-current');
    list.querySelector(`.rail-heading[data-order="${this.view.selected}"][data-heading="${this.active}"]`)
      ?.setAttribute('aria-current', 'location');
  }

  async read(order) {
    if (this.pages.has(order)) return this.pages.get(order);
    const pending = engineApart('headings', { id: this.view.id, order }).then(outline);
    this.pages.set(order, pending);
    try {
      const nodes = await pending;
      if (this.pages.get(order) === pending) this.pages.set(order, nodes);
      return nodes;
    } catch (error) {
      if (this.pages.get(order) === pending) this.pages.delete(order);
      throw error;
    }
  }

  disclosure(title, expanded, toggle) {
    return h('button.rail-toggle', {
      type: 'button', 'aria-label': `${expanded ? 'Collapse' : 'Expand'} ${title}`,
      'aria-expanded': String(expanded), onclick: toggle,
    });
  }

  rows(order, nodes, expanded, depth = 1, baseDepth = 0) {
    const baseIndent = Math.min(baseDepth, 5) * 12;
    return nodes.flatMap(({ title, index, children }) => {
      const key = `${order}:${index}`;
      const shown = !expanded || !this.closed.has(key);
      const button = h('button.rail-heading', {
        type: 'button', tabIndex: -1, 'data-order': order, 'data-heading': index,
        style: {
          paddingInlineStart: expanded ? `${30 + baseIndent + depth * 14}px` : '10px',
          '--depth': String(Math.min(baseDepth + depth, 4)),
        },
        onpointerenter: (e) => this.view.showChapterHint(e.currentTarget),
        onfocus: (e) => this.view.showChapterHint(e.currentTarget, { immediate: true }),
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
        toggle.style.marginLeft = `${baseIndent + depth * 14}px`;
        result.push(toggle);
      }
      if (shown) result.push(...this.rows(order, children, expanded, depth + 1, baseDepth));
      return result;
    });
  }

  render() {
    const { contents, chapterRows } = this.view;
    const expanded = contents.classList.contains('expanded');
    for (const item of chapterRows.querySelectorAll('.rail-heading, .rail-toggle')) item.remove();
    this.visible?.disconnect();
    this.visible = null;
    if (expanded) {
      // Read only chapters near the viewport. An unknown outline is not
      // evidence that a chapter has anything to expand.
      this.visible = new IntersectionObserver((entries, observer) => {
        for (const { target: row, isIntersecting } of entries) {
          if (!isIntersecting || observer !== this.visible) continue;
          observer.unobserve(row);
          const order = Number(row.dataset.order);
          this.read(order).then(nodes => {
            if (nodes?.length && observer === this.visible && row.isConnected) {
              this.renderChapter(row, nodes, true);
              this.highlight();
            }
          }, (error) => {
            if (observer !== this.visible || !row.isConnected || this.view.listening?.signal.aborted
              || error.message === `The library has no document ${this.view.id}`) return;
            throw error;
          });
        }
      }, { root: chapterRows, rootMargin: '100px' });
    }
    for (const row of chapterRows.querySelectorAll(expanded ? '.chapter' : '.chapter.selected')) {
      if (row.matches('.failed, .pending')) continue;
      const nodes = this.pages.get(Number(row.dataset.order));
      if (Array.isArray(nodes)) this.renderChapter(row, nodes, expanded);
      else if (expanded) this.visible.observe(row);
    }
    this.highlight();
  }

  renderChapter(row, nodes, expanded) {
    if (!nodes.length) return;
    const order = Number(row.dataset.order);
    const current = order === this.view.selected;
    const shown = expanded ? this.expansion.get(order) ?? (current && this.view.reader.clientHeight >= 320) : current;
    const items = [];
    const baseDepth = Number(row.dataset.depth ?? 0);
    if (expanded) {
      const toggle = this.disclosure(row.textContent, shown, () => {
        this.expansion.set(order, !shown);
        this.render();
        row.focus({ preventScroll: true });
      });
      toggle.style.marginLeft = `${Math.min(baseDepth, 5) * 12}px`;
      items.push(toggle);
    }
    if (shown) items.push(...this.rows(order, nodes, expanded, 1, baseDepth));
    row.after(...items);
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
