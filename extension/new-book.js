// Headless New Book session state: tracks the active tab's page, discovered
// tables of contents, checked/reordered entries, manually added or picked
// links, and launches background book fetches.
//
// All chapters live in one list: the current page (always included) plus pages
// from the selected table of contents, with manual additions inserted inline.
//
// `engine.js` keeps one session per tab until the tab closes, so closing the
// popup while picking links on the page preserves state. Active fetches belong
// to `Store` and keep running independently of the tab or popup.

import { addressesIn, addressesOf, checkedSitemap, totalCount } from './books.js';

let candidateIds = 0;
const candidate = (found) => ({ ...found, id: ++candidateIds, url_count: found.url_count ?? totalCount(found.urls) });

let entryIds = 0;
/** Wraps raw TOC URLs as list entries with unique IDs and origin flags
 * (`listed` for discovered entries, `added` for user-inserted links). */
const entriesOf = (urls, marks) => (urls ?? []).map((entry) => ({
  id: ++entryIds, url: entry.url, title: entry.title ?? '', sub_urls: entriesOf(entry.sub_urls, marks), ...marks,
}));

/** Strips the URL fragment so two anchors on the same page match. */
const pageOf = (address) => address.split('#')[0];

/** Flattens `entries` and all nested `sub_urls` in reading order. */
const everyEntry = (entries) => entries.flatMap((entry) => [entry, ...everyEntry(entry.sub_urls)]);

/** Finds the sibling array containing entry `id` (searching nested lists), or
 * returns null if not found. */
function siblingsOf(entries, id) {
  for (const entry of entries) {
    if (entry.id === id) {
      return entries;
    }
    const under = siblingsOf(entry.sub_urls, id);
    if (under) {
      return under;
    }
  }
  return null;
}

export class NewBook {
  constructor(store) {
    this.store = store;
    Object.assign(this, {
      /** Active tab page metadata and captured HTML: `{ url, title, html }`. */
      page: null,
      candidates: [],
      selectedId: null,
      /** Unified chapter list (current page, selected TOC entries, and manually
       * added links): `{ id, url, title, sub_urls, listed, added }`. */
      entries: [],
      /** Entry ID for the current page (always kept checked). */
      ownId: null,
      /** True if the user reordered entries or inserted custom links. */
      arranged: false,
      /** URLs explicitly unchecked by the user. */
      excluded: new Set(),
      /** Active inline insert target (`{ id, below, picked }`) above or below
       * entry `id`, tracking entries inserted by the current Pick in Page action. */
      adding: null,
      discovering: false,
      /** Status or error notice shown when discovery finds nothing or fails. */
      message: '',
      followInternalLinks: false,
    });
  }

  changed() {
    this.store.changed();
  }

  get selected() {
    return this.candidates.find((c) => c.id === this.selectedId) ?? null;
  }

  /** Checked entries in hierarchical order, ready to fetch. */
  get sitemap() {
    return checkedSitemap(this.entries, this.excluded);
  }

  /** All manually added entries, regardless of where they were moved. */
  get added() {
    const added = (entries) => entries.flatMap((entry) => (entry.added ? [entry] : added(entry.sub_urls)));
    return added(this.entries);
  }

  /** Populates `entries` from candidate `chosen` (or just the current page).
   * Prepends the current page if not already listed, and appends any manually
   * added links. */
  list(chosen) {
    const added = this.added;
    const listed = entriesOf(chosen?.urls, { listed: true });
    let own = everyEntry(listed).find((entry) => pageOf(entry.url) === pageOf(this.page.url));
    if (!own) {
      [own] = entriesOf([{ url: this.page.url }], {});
      listed.unshift(own);
    }
    Object.assign(this, {
      entries: [...listed, ...added], ownId: own.id, arranged: added.length > 0, excluded: new Set(), adding: null,
    });
  }

  /** Selects candidate list `id`, preserving edits if `id` is already active. */
  select(id) {
    if (id !== this.selectedId || this.entries.length === 0) {
      this.selectedId = id;
      this.list(this.selected);
    }
    this.changed();
  }

  // Active page

  /** Initializes or refreshes the session for `page`. Same URL preserves
   * current selections; a new URL resets and triggers TOC discovery. */
  open(page) {
    if (this.page?.url === page.url) {
      this.page = page;
      // Close the inline add row once links picked on the page have been inserted.
      if (this.adding?.picked) {
        this.adding = null;
        this.changed();
      }
      return;
    }
    Object.assign(this, { page, candidates: [], selectedId: null, entries: [], message: '', discovering: false });
    this.list(null);
    this.changed();
    this.discover();
  }

  /** Re-runs TOC discovery against the tab's latest HTML (useful for pages
   * that load more links dynamically or on scroll). */
  lookAgain(page) {
    this.page = page;
    this.discover();
  }

  async discover() {
    const page = this.page;
    this.discovering = true;
    this.message = '';
    this.changed();
    const loader = this.store.loader();
    // Parse links directly from the page HTML first (instant), then query site feeds and sitemaps.
    for (const searchSite of [false, true]) {
      let found = [];
      let failure = '';
      try {
        found = await this.store.discovery.call('discoverToc', [page.html, page.url, searchSite], { loader });
      } catch (error) {
        failure = `Couldn't scan for pages: ${error.message}`;
      }
      // The user may have navigated to another page in the meantime.
      if (this.page?.url !== page.url) {
        return;
      }
      this.message = failure || this.message;
      this.show(found);
    }
    this.discovering = false;
    if (this.candidates.length === 0) {
      this.message ||= 'No table of contents was found for this page. Hover the row and click + on its top or bottom edge to paste URLs or pick links on the page.';
    }
    this.changed();
  }

  /** Replaces discovered candidates while keeping the current selection (and
   * user edits) if an equivalent candidate is still present. */
  show(found) {
    const chosen = this.selected;
    this.candidates = found.map(candidate);
    const same = chosen && (this.candidates.find((c) => c.id === chosen.id)
      ?? this.candidates.find((c) => c.source === chosen.source && c.label === chosen.label && c.url_count === chosen.url_count));
    if (same) {
      this.selectedId = same.id;
      this.changed();
    } else {
      this.select(this.candidates[0]?.id ?? null);
    }
  }

  // Chapter list

  checkAll() {
    this.excluded = new Set();
    this.changed();
  }

  /** Unchecks every entry except the current page. */
  uncheckAll() {
    this.excluded = new Set(addressesOf(this.entries));
    this.excluded.delete(this.entry(this.ownId).url);
    this.changed();
  }

  entry(id) {
    return everyEntry(this.entries).find((entry) => entry.id === id) ?? null;
  }

  /** Checks or unchecks an entry and its nested children, keeping the current
   * page checked. */
  setChecked(id, checked) {
    const entry = this.entry(id);
    const own = this.entry(this.ownId).url;
    for (const address of addressesOf(entry ? [entry] : [])) {
      if (checked || address === own) {
        this.excluded.delete(address);
      } else {
        this.excluded.add(address);
      }
    }
    this.changed();
  }

  /** Moves entry `id` (and its children) directly above or below entry `to`. */
  move(id, to, below) {
    const moved = this.entry(id);
    if (!moved || id === to || everyEntry(moved.sub_urls).some((entry) => entry.id === to) || !this.entry(to)) {
      return;
    }
    const from = siblingsOf(this.entries, id);
    from.splice(from.indexOf(moved), 1);
    const beside = siblingsOf(this.entries, to);
    beside.splice(beside.findIndex((entry) => entry.id === to) + (below ? 1 : 0), 0, moved);
    this.arranged = true;
    this.changed();
  }

  /** Moves entry `id` one position up or down among its siblings. */
  step(id, down) {
    const beside = siblingsOf(this.entries, id) ?? [];
    const next = beside[beside.findIndex((entry) => entry.id === id) + (down ? 1 : -1)];
    if (next) {
      this.move(id, next.id, down);
    }
  }

  /** Opens the inline add-links row above or below entry `id`. */
  beginAdding(id, below) {
    this.adding = this.entry(id) ? { id, below, picked: null } : null;
    this.message = '';
    this.changed();
  }

  cancelAdding() {
    this.adding = null;
    this.changed();
  }

  /** Inserts `urls` (checked) at the active add target. URLs already in the
   * list are checked in place without duplicating them. Returns inserted entries. */
  insert(urls) {
    const have = new Set(addressesOf(this.entries));
    addressesOf(urls).forEach((address) => this.excluded.delete(address));
    const fresh = entriesOf(urls.filter((entry) => !have.has(entry.url)), { added: true });
    const beside = siblingsOf(this.entries, this.adding.id);
    beside.splice(beside.findIndex((entry) => entry.id === this.adding.id) + (this.adding.below ? 1 : 0), 0, ...fresh);
    this.arranged ||= fresh.length > 0;
    return fresh;
  }

  /** Parses and inserts URLs pasted into the active add-links row. */
  addLinks(text) {
    if (!this.adding) {
      return;
    }
    const urls = addressesIn(text);
    if (urls.length === 0) {
      this.message = 'Enter one or more page URLs separated by spaces or new lines.';
    } else {
      this.insert(urls.map((url) => ({ url, title: '', sub_urls: [] })));
      this.message = '';
      this.adding = null;
    }
    this.changed();
  }

  /** Handles a section selected via Pick in Page, replacing any previously
   * picked entries at the active add row and returning the count of links found. */
  async picked({ html, url }) {
    if (!this.adding || !this.page || pageOf(this.page.url) !== pageOf(url)) {
      return 0;
    }
    const urls = html ? await this.store.discovery.call('linksInHtml', [html, url]) : [];
    if (!this.adding) {
      return 0;
    }
    for (const entry of this.adding.picked ?? []) {
      const beside = siblingsOf(this.entries, entry.id);
      beside?.splice(beside.indexOf(entry), 1);
    }
    this.adding.picked = urls.length ? this.insert(urls) : null;
    this.changed();
    return totalCount(urls);
  }

  setFollowInternalLinks(follow) {
    this.followInternalLinks = follow;
    this.changed();
  }

  // Fetching

  /** Builds the persisted `source` descriptor so Refetch can reproduce this
   * book's page discovery, custom ordering, additions, and exclusions. Falls
   * back to an explicit link list when no discovered TOC entries are selected. */
  get source() {
    const chosen = this.selected;
    const pages = this.sitemap;
    const ofTheList = everyEntry(this.entries)
      .some((entry) => entry.listed && entry.id !== this.ownId && !this.excluded.has(entry.url));
    if (!chosen || !ofTheList) {
      return {
        address: this.page.url, toc: 'links', toc_label: 'Pages given', links: pages, excluded: [], follow_internal_links: this.followInternalLinks,
      };
    }
    return {
      address: this.page.url,
      toc: chosen.source,
      toc_label: chosen.label,
      includes_address: true,
      arranged: this.arranged ? pages : undefined,
      excluded: [...this.excluded].sort(),
      follow_internal_links: this.followInternalLinks,
    };
  }

  /** Starts fetching the selected pages into a new book, naming the in-flight
   * fetch after its first page until the book is stored. */
  fetchPages() {
    const pages = this.sitemap;
    if (!this.page || pages.length === 0) {
      return;
    }
    const [first] = pages;
    const name = first.title || (first.url === this.page.url && this.page.title) || new URL(first.url).host;
    this.store.newFetch(name).start(pages, this.source);
  }

  /** Returns a serializable snapshot of session state for the popup UI. */
  snapshot() {
    const shown = (entries) => entries.map(({ id, url, title, sub_urls, added }) => ({ id, url, title, added: Boolean(added), sub_urls: shown(sub_urls) }));
    return {
      page: this.page && { url: this.page.url, title: this.page.title },
      candidates: this.candidates.map(({ id, source, label, url_count, urls }) => ({ id, source, label, url_count, first: urls[0]?.title ?? '' })),
      selectedId: this.selectedId,
      entries: shown(this.entries),
      ownId: this.ownId,
      excluded: [...this.excluded],
      pageCount: totalCount(this.sitemap),
      listedCount: totalCount(this.entries),
      adding: this.adding && { id: this.adding.id, below: this.adding.below },
      discovering: this.discovering,
      message: this.message,
      followInternalLinks: this.followInternalLinks,
    };
  }
}
