import { addressesIn, addressesOf, checkedSitemap, totalCount } from './books.js';

let candidateIds = 0;
const candidate = (found) => ({ ...found, id: ++candidateIds, url_count: found.url_count ?? totalCount(found.urls) });

let entryIds = 0;
const entriesOf = (urls, marks) => (urls ?? []).map((entry) => ({
  id: ++entryIds, url: entry.url, title: entry.title ?? '', sub_urls: entriesOf(entry.sub_urls, marks), ...marks,
}));

const pageOf = (address) => address.split('#')[0];

const everyEntry = (entries) => entries.flatMap((entry) => [entry, ...everyEntry(entry.sub_urls)]);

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
      page: null,
      candidates: [],
      selectedId: null,
      entries: [],
      ownId: null,
      arranged: false,
      excluded: new Set(),
      adding: null,
      discovering: false,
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

  get sitemap() {
    return checkedSitemap(this.entries, this.excluded);
  }

  get added() {
    const added = (entries) => entries.flatMap((entry) => (entry.added ? [entry] : added(entry.sub_urls)));
    return added(this.entries);
  }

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

  select(id) {
    if (id !== this.selectedId || this.entries.length === 0) {
      this.selectedId = id;
      this.list(this.selected);
    }
    this.changed();
  }


  open(page) {
    if (this.page?.url === page.url) {
      this.page = page;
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
    for (const searchSite of [false, true]) {
      let found = [];
      let failure = '';
      try {
        found = await this.store.discovery.call('discoverToc', [page.html, page.url, searchSite], { loader });
      } catch (error) {
        failure = `Couldn't scan for pages: ${error.message}`;
      }
      if (this.page?.url !== page.url) {
        return;
      }
      this.message = failure || this.message;
      this.show(found);
    }
    this.discovering = false;
    this.changed();
  }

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


  checkAll() {
    this.excluded = new Set();
    this.changed();
  }

  uncheckAll() {
    this.excluded = new Set(addressesOf(this.entries));
    this.excluded.delete(this.entry(this.ownId).url);
    this.changed();
  }

  entry(id) {
    return everyEntry(this.entries).find((entry) => entry.id === id) ?? null;
  }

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

  step(id, down) {
    const beside = siblingsOf(this.entries, id) ?? [];
    const next = beside[beside.findIndex((entry) => entry.id === id) + (down ? 1 : -1)];
    if (next) {
      this.move(id, next.id, down);
    }
  }

  beginAdding(id, below) {
    this.adding = this.entry(id) ? { id, below, picked: null } : null;
    this.message = '';
    this.changed();
  }

  cancelAdding() {
    this.adding = null;
    this.changed();
  }

  insert(urls) {
    const have = new Set(addressesOf(this.entries));
    addressesOf(urls).forEach((address) => this.excluded.delete(address));
    const fresh = entriesOf(urls.filter((entry) => !have.has(entry.url)), { added: true });
    const beside = siblingsOf(this.entries, this.adding.id);
    beside.splice(beside.findIndex((entry) => entry.id === this.adding.id) + (this.adding.below ? 1 : 0), 0, ...fresh);
    this.arranged ||= fresh.length > 0;
    return fresh;
  }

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

  fetchPages() {
    const pages = this.sitemap;
    if (!this.page || pages.length === 0) {
      return;
    }
    const [first] = pages;
    const name = first.title || (first.url === this.page.url && this.page.title) || new URL(first.url).host;
    this.store.newFetch(name).start(pages, this.source, this.page.faviconUrl);
  }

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
