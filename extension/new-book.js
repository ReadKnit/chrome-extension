import { addressesIn, addressesOf, checkedSitemap, everyEntry, pageOf } from './books.js';

let entryIds = 0;
const CHROME_TAB_LABELS = new Set(['read', 'view', 'article', 'view source', 'edit', 'view history']);

function entriesOf(urls, include = () => true) {
  return (urls ?? []).flatMap(({ url, title, sub_urls }) => {
    const entry = { id: ++entryIds, url, title: title ?? '' };
    const keep = include(entry);
    entry.sub_urls = entriesOf(sub_urls, include);
    return keep ? entry : entry.sub_urls;
  });
}

function locate(entries, id) {
  for (const [index, entry] of entries.entries()) {
    if (entry.id === id) return { entries, index, entry };
    const found = locate(entry.sub_urls, id);
    if (found) return found;
  }
}

export class NewBook {
  constructor(store, discovered = () => {}) {
    this.discovered = discovered;
    this.store = store;
    this.scan = 0;
    this.discovering = false;
    this.message = '';
    this.reset(null);
  }

  reset(page) {
    this.page = page;
    this.entries = page ? entriesOf([{ url: page.url }]) : [];
    this.ownId = this.entries[0]?.id ?? null;
    this.arranged = false;
    this.adding = null;
    this.followInternalLinks = true;
    this.checkAll();
  }

  get sitemap() {
    return checkedSitemap(this.entries, this.excluded);
  }

  restore(selection) {
    this.page = selection.page;
    this.entries = selection.entries;
    this.ownId = selection.ownId;
    this.excluded = new Set(selection.excluded);
    this.arranged = selection.arranged;
    this.selectNew = selection.selectNew;
    this.followInternalLinks = selection.followInternalLinks;
    for (const entry of everyEntry(this.entries)) entryIds = Math.max(entryIds, entry.id);
  }

  open(page) {
    if (this.page?.url === page.url) {
      this.page = page;
      if (this.adding?.picked) this.adding = null;
      return;
    }
    this.reset(page);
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
      this.discovered();
    }
  }

  show(urls) {
    const previous = new Map(everyEntry(this.entries).map((entry) => [pageOf(entry.url), entry]));
    const own = previous.get(pageOf(this.page.url));
    const append = this.arranged || this.adding;
    let includesOwn = false;
    const listed = entriesOf(urls, (entry) => {
      const key = pageOf(entry.url);
      const old = previous.get(key);
      if (append && old) return false;
      entry.listed = true;
      if (old) {
        entry.id = old.id;
        if (old === own && CHROME_TAB_LABELS.has(entry.title.trim().toLowerCase())) entry.title = '';
        includesOwn ||= old === own;
        if (this.excluded.delete(old.url)) this.excluded.add(entry.url);
      } else if (!this.selectNew) this.excluded.add(entry.url);
      if (append) previous.set(key, entry);
      return true;
    });
    if (append) this.entries.push(...listed);
    else this.entries = includesOwn ? listed : [own, ...listed];
  }

  checkAll(checked = true) {
    this.selectNew = checked;
    this.excluded = new Set(checked ? [] : addressesOf(this.entries));
  }

  entry(id) {
    return locate(this.entries, id)?.entry ?? null;
  }

  setChecked(id, checked) {
    const entry = this.entry(id);
    if (!entry) return;
    for (const { url } of everyEntry([entry])) {
      if (checked) this.excluded.delete(url);
      else this.excluded.add(url);
    }
  }

  move(id, to, below) {
    const from = locate(this.entries, id);
    if (!from || id === to) return;
    // Detach first so a descendant cannot become the new parent.
    from.entries.splice(from.index, 1);
    const target = locate(this.entries, to);
    if (!target) {
      from.entries.splice(from.index, 0, from.entry);
      return;
    }
    target.entries.splice(target.index + Number(below), 0, from.entry);
    this.arranged = true;
  }

  step(id, down) {
    const row = locate(this.entries, id);
    if (!row) return;
    const { entries, index } = row;
    const other = index + (down ? 1 : -1);
    if (!entries[other]) return;
    [entries[index], entries[other]] = [entries[other], entries[index]];
    this.arranged = true;
  }

  beginAdding(id, below) {
    this.adding = this.entry(id) ? { id, below, picked: null } : null;
    this.message = '';
  }

  cancelAdding() {
    this.adding = null;
  }

  insert(urls) {
    const have = new Map();
    const { picked, id, below } = this.adding;
    let target;
    const collect = (entries) => {
      const kept = picked?.size ? entries.filter((entry) => !picked.has(entry)) : entries;
      for (const [index, entry] of kept.entries()) {
        if (entry.id === id) target = { entries: kept, index };
        have.set(pageOf(entry.url), entry.url);
        entry.sub_urls = collect(entry.sub_urls);
      }
      return kept;
    };
    this.entries = collect(this.entries);
    let count = 0;
    const fresh = entriesOf(urls, ({ url }) => {
      count++;
      const key = pageOf(url);
      if (have.has(key)) {
        this.excluded.delete(have.get(key));
        return false;
      }
      have.set(key, url);
      return true;
    });
    target.entries.splice(target.index + Number(below), 0, ...fresh);
    this.arranged ||= fresh.length > 0;
    this.adding.picked = urls.length ? new Set(fresh) : null;
    return count;
  }

  addLinks(text) {
    if (!this.adding) return;
    const urls = addressesIn(text);
    if (urls.length === 0) {
      this.message = 'Enter one or more page URLs separated by spaces or new lines.';
    } else {
      this.insert(urls.map((url) => ({ url })));
      this.message = '';
      this.adding = null;
    }
  }

  async picked({ html, url }) {
    const adding = this.adding;
    if (!adding || pageOf(this.page.url) !== pageOf(url)) return 0;
    const urls = html ? await this.store.discovery.call('linksInHtml', [html, url]) : [];
    if (adding !== this.adding) return 0;
    const count = this.insert(urls);
    this.discovered();
    return count;
  }

  setFollowInternalLinks(follow) {
    this.followInternalLinks = follow;
  }

  source(pages = this.sitemap) {
    const listed = [];
    let includesAddress = false;
    for (const entry of everyEntry(this.entries)) {
      if (this.excluded.has(entry.url)) continue;
      if (entry.id === this.ownId) includesAddress = true;
      else if (entry.listed) listed.push(entry.url);
    }
    if (!listed.length) {
      return {
        address: this.page.url, toc: 'links', toc_label: 'Pages given', links: pages, excluded: [...this.excluded].sort(), follow_internal_links: this.followInternalLinks,
      };
    }
    return {
      address: this.page.url,
      toc: 'merged',
      toc_pages: listed,
      includes_address: includesAddress,
      arranged: this.arranged ? pages : undefined,
      excluded: [...this.excluded].sort(),
      follow_internal_links: this.followInternalLinks,
    };
  }

  matchingBooks() {
    return this.store.engine.call('matchingBooks', [[this.page.url, ...addressesOf(this.sitemap)]]);
  }

  fetchPages(choice) {
    const pages = this.sitemap;
    if (!this.page || !pages.length) throw new Error('Select at least one page before downloading.');
    const [first] = pages;
    const name = first.title || (first.url === this.page.url && this.page.title) || new URL(first.url).host;
    const source = this.source(pages);
    this.store.newFetch(name, choice?.replacing).start(pages, source, this.page.faviconUrl, choice);
  }

  snapshot() {
    let pageCount = 0;
    let listedCount = 0;
    for (const { url } of everyEntry(this.entries)) {
      listedCount++;
      if (!this.excluded.has(url)) pageCount++;
    }
    return {
      page: this.page && { url: this.page.url, title: this.page.title, faviconUrl: this.page.faviconUrl },
      arranged: this.arranged,
      selectNew: this.selectNew,
      entries: this.entries,
      ownId: this.ownId,
      excluded: [...this.excluded],
      pageCount, listedCount,
      adding: this.adding && { id: this.adding.id, below: this.adding.below },
      discovering: this.discovering,
      message: this.message,
      followInternalLinks: this.followInternalLinks,
    };
  }
}
