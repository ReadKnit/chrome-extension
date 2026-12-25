// A single scroll surface keeps the last lines and the next heading on screen
// together. The reading position is always relative to a chapter, even when
// earlier chapters have been inserted or released.
export class ChapterFlow {
  constructor(first, { load, render }) {
    this.pages = [first];
    this.active = first;
    this.view = first.root.ownerDocument.defaultView;
    this.load = load;
    this.render = render;
    this.pending = new Map();
  }

  get offset() {
    return -this.active.root.getBoundingClientRect().top;
  }

  get progress() {
    const distance = this.active.root.getBoundingClientRect().height - this.view.innerHeight;
    if (distance <= 0) return 1;
    return Math.min(1, Math.max(0, this.offset / distance));
  }

  reading() {
    const line = Math.min(175, this.view.innerHeight * .32);
    return this.pages.findLast(page => page.root.firstElementChild.getBoundingClientRect().top <= line
      || page.root.getBoundingClientRect().top <= 1)
      ?? this.pages[0];
  }

  // Pager jumps use the same scroll surface as wheel, keyboard and touch.
  jump(page) {
    const view = this.view;
    const delta = page.root.getBoundingClientRect().top;
    this.jumping = Math.abs(delta) > 1 && !view.matchMedia('(prefers-reduced-motion: reduce)').matches;
    view.scrollTo({ top: view.scrollY + delta, behavior: this.jumping ? 'smooth' : 'instant' });
  }

  nearEdge(backward = false) {
    const edge = backward ? this.pages[0] : this.pages.at(-1);
    const bounds = edge.root.getBoundingClientRect();
    return backward ? bounds.top > -this.view.innerHeight : bounds.bottom < 2 * this.view.innerHeight;
  }

  // A click during a preload shares its request. Never append to a frame
  // that has since been replaced or to a stale version of the outline.
  async extend(backward = false) {
    const edge = backward ? this.pages[0] : this.pages.at(-1);
    const index = edge.index + (backward ? -1 : 1);
    if (this.pending.has(index)) return this.pending.get(index);
    const request = this.load(index);
    if (!request) return;
    const pending = request.then(chapter => {
      if (this.pending.get(index) !== pending || !edge.root.isConnected) {
        chapter.imageUrls.forEach(url => URL.revokeObjectURL(url));
        return;
      }
      const page = this.render(chapter, index);
      if (backward) {
        this.anchored(() => edge.root.before(page.root));
        this.pages.unshift(page);
      } else {
        edge.root.after(page.root);
        this.pages.push(page);
      }
      return page;
    }).finally(() => {
      // A quick switch back to continuous may already have requested this page again.
      if (this.pending.get(index) === pending) this.pending.delete(index);
    });
    this.pending.set(index, pending);
    return pending;
  }

  anchored(change) {
    const before = this.offset;
    change();
    const delta = before - this.offset;
    if (delta) this.view.scrollBy({ top: delta, behavior: 'instant' });
  }

  keepActive() {
    this.pending.clear();
    const top = this.jumping ? 0 : this.offset;
    this.jumping = false;
    for (const page of this.pages) {
      if (page !== this.active) page.release();
    }
    this.pages = [this.active];
    this.view.scrollTo({ top, behavior: 'instant' });
  }

  // Keep a neighbour on either side and any other pages still in view.
  trim() {
    const active = this.pages.indexOf(this.active);
    if (this.pending.size || this.jumping) return;
    this.anchored(() => {
      this.pages = this.pages.filter((page, index) => {
        if (Math.abs(active - index) <= 1) return true;
        const bounds = page.root.getBoundingClientRect();
        if (bounds.bottom >= -this.view.innerHeight && bounds.top <= 2 * this.view.innerHeight) return true;
        page.release();
        return false;
      });
    });
  }

  close() {
    this.pending.clear();
    for (const page of this.pages) page.release();
  }
}
