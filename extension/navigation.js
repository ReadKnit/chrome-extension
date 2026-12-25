// The frame mirrors this state for styling and inspection. Only a completed
// load can become the current chapter.
export class ReaderNavigation {
  constructor(book, place, steps) {
    this.book = book;
    this.steps = steps;
    this.place = { ...place };
    this.shown = null;
    this.loading = null;
  }

  get selected() { return this.place.chapter; }

  get current() {
    return this.shown !== null && this.shown.order === this.selected;
  }

  refresh(order, ready, { live, first }) {
    this.place.chapter = order;
    if (live && this.loading?.chapter === order) return 'loading';
    if (this.current) {
      if (this.shown.ready && (live || (first && !this.shown.pendingImages))) return 'keep';
      if (live && !ready && !this.shown.ready) return 'keep';
    }
    return 'reload';
  }

  go(place, fallback) {
    const chapter = place?.chapter ?? fallback;
    const scrollOnly = chapter === this.selected && this.current && !this.loading
      && (this.place.found ?? null) === (place?.found ?? null);
    this.place = { ...place, chapter };
    return scrollOnly;
  }

  begin(scroll) {
    this.loading = this.selected == null ? null : { ...this.place };
    if (this.loading && this.current && scroll != null) this.loading.scroll = scroll;
    return this.loading;
  }

  replaceFrame(request) {
    if (request !== this.loading) return false;
    this.shown = null;
    return true;
  }

  finish(request, frame) {
    if (request !== this.loading) return false;
    this.loading = null;
    if (frame) this.show(request.chapter, frame);
    return true;
  }

  show(order, frame) {
    this.shown = { order, ...frame };
  }

  turn(chapter, scroll) {
    this.steps.keepScroll(scroll);
    this.go({ book: this.book, chapter });
    this.steps.pushPlace(this.place);
  }

  navigate(chapter, fragment, heading, scroll) {
    if (this.current) this.steps.keepScroll(scroll);
    this.steps.navigate({ book: this.book, chapter, fragment, heading });
  }
}
