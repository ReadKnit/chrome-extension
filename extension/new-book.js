import { addressesIn, addressesOf, checkedSitemap, totalCount } from './books.js';

let entryIds = 0;
const entriesOf = (urls, marks) => (urls ?? []).map((entry) => ({
  id: ++entryIds, url: entry.url, title: entry.title ?? '', sub_urls: entriesOf(entry.sub_urls, marks), ...marks,
}));

const CHROME_TAB_LABELS = new Set(['read', 'view', 'article', 'view source', 'edit', 'view history']);

const pageOf = (address) => address.split('#')[0];

const everyEntry = (entries) => entries.flatMap((entry) => [entry, ...everyEntry(entry.sub_urls)]);

function newEntries(entries, seen) {
  return entries.flatMap((entry) => {
    const key = pageOf(entry.url);
    const known = seen.has(key);
    seen.add(key);
    const children = newEntries(entry.sub_urls, seen);
    if (known) return children;
    entry.sub_urls = children;
    return [entry];
  });
}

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
      scan: 0,
      selectNew: true,
      entries: [],
      ownId: null,
      arranged: false,
      excluded: new Set(),
      adding: null,
      discovering: false,
      message: '',
      followInternalLinks: true,
    });
  }

  changed() {
    this.store.changed();
  }

  get sitemap() {
    return checkedSitemap(this.entries, this.excluded);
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
    const [own] = entriesOf([{ url: page.url }]);
    Object.assign(this, {
      page, entries: [own], ownId: own.id, arranged: false, adding: null,
      excluded: new Set(), selectNew: true, followInternalLinks: true,
    });
    this.discover();
  }

  lookAgain(page) {
    if (page.url !== this.page?.url) return this.open(page);
    this.page = page;
    this.discover(true);
  }

  async discover(rescan = false) {
    const scan = ++this.scan;
    const page = this.page;
    this.discovering = true;
    this.message = '';
    this.changed();
    const loader = this.store.loader();
    for (const searchSite of rescan ? [true] : [false, true]) {
      try {
        const urls = await this.store.discovery.call('discoverPages', [page.html, page.url, searchSite], { loader });
        if (scan !== this.scan) return;
        this.show(urls);
        this.message = '';
      } catch (error) {
        if (scan !== this.scan) return;
        this.message = `Couldn't scan for pages: ${error.message}`;
      }
      this.discovering = !searchSite;
      this.changed();
    }
  }

  show(urls) {
    const previous = new Map(everyEntry(this.entries).map((entry) => [pageOf(entry.url), entry]));
    const listed = entriesOf(urls, { listed: true });
    const own = this.entry(this.ownId);
    let includesOwn = false;
    for (const entry of everyEntry(listed)) {
      const old = previous.get(pageOf(entry.url));
      if (old) {
        entry.id = old.id;
        if (old === own && CHROME_TAB_LABELS.has(entry.title.trim().toLowerCase())) {
          entry.title = '';
        }
        includesOwn ||= old === own;
        if (this.excluded.delete(old.url)) this.excluded.add(entry.url);
      } else if (!this.selectNew) {
        this.excluded.add(entry.url);
      }
    }
    if (this.arranged || this.adding) {
      this.entries.push(...newEntries(listed, new Set(previous.keys())));
    } else {
      if (!includesOwn) listed.unshift(own);
      this.entries = listed;
    }
  }

  checkAll() {
    this.selectNew = true;
    this.excluded = new Set();
    this.changed();
  }

  uncheckAll() {
    this.selectNew = false;
    this.excluded = new Set(addressesOf(this.entries));
    this.changed();
  }

  entry(id) {
    return everyEntry(this.entries).find((entry) => entry.id === id) ?? null;
  }

  setChecked(id, checked) {
    const entry = this.entry(id);
    for (const address of addressesOf(entry ? [entry] : [])) {
      if (checked) {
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
    const have = new Set(addressesOf(this.entries).map(pageOf));
    const requested = new Set(addressesOf(urls).map(pageOf));
    for (const address of this.excluded) {
      if (requested.has(pageOf(address))) this.excluded.delete(address);
    }
    const fresh = newEntries(entriesOf(urls, { added: true }), have);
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
    const pages = this.sitemap;
    const listed = everyEntry(this.entries)
      .filter((entry) => entry.listed && entry.id !== this.ownId && !this.excluded.has(entry.url));
    if (!listed.length) {
      return {
        address: this.page.url, toc: 'links', toc_label: 'Pages given', links: pages, excluded: [], follow_internal_links: this.followInternalLinks,
      };
    }
    return {
      address: this.page.url,
      toc: 'merged',
      toc_pages: listed.map((entry) => entry.url),
      includes_address: !this.excluded.has(this.entry(this.ownId).url),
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
