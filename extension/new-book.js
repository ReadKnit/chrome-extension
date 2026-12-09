// The New Book session, without its UI. It covers everything from the page
// the user is on, through the lists of pages found for it and the pages the
// user keeps from the chosen list, to starting the fetch of the book into
// the library.
//
// The book's pages are one list: the page itself, which is always included,
// and the pages of the chosen list. Each can be selected or deselected and
// reordered by hand. The links the user adds, typed or picked in the page,
// are placed among them.
//
// The engine's document has one session for each tab the popup was opened
// over. The popup can therefore close while the user picks links in the
// page, and find the session unchanged when it reopens. A fetch that the
// session starts belongs to the store. It is named after its first page
// until its book is in the library, so the tab can move to another page or
// start another book.

import { addressesIn, addressesOf, checkedSitemap, totalCount } from './books.js';

let candidateIds = 0;
const candidate = (found) => ({ ...found, id: ++candidateIds, url_count: found.url_count ?? totalCount(found.urls) });

let entryIds = 0;
/** Returns `urls` as entries of the list, each with an id that identifies
 * it. `marks` states their origin (`listed`: the chosen list; `added`: the
 * user). */
const entriesOf = (urls, marks) => (urls ?? []).map((entry) => ({
  id: ++entryIds, url: entry.url, title: entry.title ?? '', sub_urls: entriesOf(entry.sub_urls, marks), ...marks,
}));

/** Returns the page of `address`: the address without its fragment. Two
 * addresses that differ only in the fragment are the same page. */
const pageOf = (address) => address.split('#')[0];

/** Returns every entry of `entries` in order, including nested ones. */
const everyEntry = (entries) => entries.flatMap((entry) => [entry, ...everyEntry(entry.sub_urls)]);

/** Returns the list that contains entry `id` and its siblings, searching
 * `entries` and their nested entries. Returns null if the entry is not
 * found. */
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
      /** The page where the lists of pages are found: {url, title, html} */
      page: null,
      candidates: [],
      selectedId: null,
      /** The book's pages as listed: the page itself and the pages of the
       * chosen list, in the user's order, with the links the user added among
       * them. Each is `{id, url, title, sub_urls, listed, added}` */
      entries: [],
      /** The id of the entry of the page itself, which stays checked */
      ownId: null,
      /** Whether the user reordered the entries or added to them */
      arranged: false,
      /** The URLs of the entries the user unchecked */
      excluded: new Set(),
      /** Where links are being added: `{id, below, picked}`, which means above
       * or below entry `id`. `picked` is the entries inserted there for the
       * user's pick in the page, once there is one */
      adding: null,
      discovering: false,
      /** The reason there is nothing to choose from, when that is the case */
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

  /** The pages the user kept, nested as they are listed. */
  get sitemap() {
    return checkedSitemap(this.entries, this.excluded);
  }

  /** The links the user added, wherever they were moved to. */
  get added() {
    const added = (entries) => entries.flatMap((entry) => (entry.added ? [entry] : added(entry.sub_urls)));
    return added(this.entries);
  }

  /** Lists the pages of `chosen`, or only the page itself when `chosen` is
   * empty. The page itself comes first, unless the chosen list already
   * contains it. The links the user added come after them. */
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

  /** Chooses list `id` from the lists found. Choosing the current list again
   * keeps the user's changes to it. */
  select(id) {
    if (id !== this.selectedId || this.entries.length === 0) {
      this.selectedId = id;
      this.list(this.selected);
    }
    this.changed();
  }

  // The page

  /** Opens the page the popup was opened over, as its tab shows it. The same
   * page keeps what was found and chosen for it. A different page starts
   * from scratch. */
  open(page) {
    if (this.page?.url === page.url) {
      this.page = page;
      // The links picked in the page for a row are added, so the row is finished.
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

  /** Searches for the lists of pages again, in the page's current state. This
   * is for a page that shows more after it has loaded or as it is scrolled. */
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
    // The lists in the page itself come first and immediately. The site's
    // feeds and sitemap need separate requests.
    for (const searchSite of [false, true]) {
      let found = [];
      let failure = '';
      try {
        found = await this.store.discovery.call('discoverToc', [page.html, page.url, searchSite], { loader });
      } catch (error) {
        failure = `Couldn't look for the pages this page leads to: ${error.message}`;
      }
      // The user may have moved to another page in the meantime.
      if (this.page?.url !== page.url) {
        return;
      }
      this.message = failure || this.message;
      this.show(found);
    }
    this.discovering = false;
    if (this.candidates.length === 0) {
      this.message ||= 'No list of pages was found in this page. Point at its row and click the + button to add other links manually.';
    }
    this.changed();
  }

  /** Replaces the lists that discovery found before with the lists it found
   * now. The user's choice is kept, with their changes, if it is still among
   * them. */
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

  // The list

  checkAll() {
    this.excluded = new Set();
    this.changed();
  }

  /** Unchecks every page except the page itself, so the book is that page
   * only. */
  uncheckAll() {
    this.excluded = new Set(addressesOf(this.entries));
    this.excluded.delete(this.entry(this.ownId).url);
    this.changed();
  }

  entry(id) {
    return everyEntry(this.entries).find((entry) => entry.id === id) ?? null;
  }

  /** Checks or unchecks an entry and the entries nested under it. The page
   * itself stays checked. */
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

  /** Moves entry `id`, with the entries nested under it, above or below entry `to`. */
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

  /** Opens a row above or below entry `id`, for adding links. */
  beginAdding(id, below) {
    this.adding = this.entry(id) ? { id, below, picked: null } : null;
    this.message = '';
    this.changed();
  }

  cancelAdding() {
    this.adding = null;
    this.changed();
  }

  /** Inserts `urls`, checked, where links are being added. A URL that is
   * already in the list stays where it is and is checked. Returns the
   * inserted entries. */
  insert(urls) {
    const have = new Set(addressesOf(this.entries));
    addressesOf(urls).forEach((address) => this.excluded.delete(address));
    const fresh = entriesOf(urls.filter((entry) => !have.has(entry.url)), { added: true });
    const beside = siblingsOf(this.entries, this.adding.id);
    beside.splice(beside.findIndex((entry) => entry.id === this.adding.id) + (this.adding.below ? 1 : 0), 0, ...fresh);
    this.arranged ||= fresh.length > 0;
    return fresh;
  }

  /** Adds the links the user typed, where links are being added. */
  addLinks(text) {
    if (!this.adding) {
      return;
    }
    const urls = addressesIn(text);
    if (urls.length === 0) {
      this.message = 'Enter the address of a page, or several with a space or a line between them.';
    } else {
      this.insert(urls.map((url) => ({ url, title: '', sub_urls: [] })));
      this.message = '';
      this.adding = null;
    }
    this.changed();
  }

  /** Handles the user clicking a part of the page while picking. Its links
   * are inserted where links are being added, and replace the links picked
   * there before. Returns the number of pages the part lists. */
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

  // The fetch

  /** How the kept pages were found, which is stored with the book so that
   * Refetch repeats the same steps from the same page. A list found in the
   * page is found in it again, with the page itself among its pages. The
   * source also records the user's order and added links, when there are
   * any. When no page of a list is kept, the pages are fetched again
   * unchanged. */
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

  /** Fetches the kept pages into a new book. Until the book is in the
   * library, the fetch is named after what is known of its first page: its
   * title in the list, the title of the page under the popup when it is that
   * page, or its site. */
  fetchPages() {
    const pages = this.sitemap;
    if (!this.page || pages.length === 0) {
      return;
    }
    const [first] = pages;
    const name = first.title || (first.url === this.page.url && this.page.title) || new URL(first.url).host;
    this.store.newFetch(name).start(pages, this.source);
  }

  /** Returns the state the popup shows. */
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
