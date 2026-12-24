export function* everyEntry(entries) {
  for (const entry of entries ?? []) {
    yield entry;
    yield* everyEntry(entry.sub_urls);
  }
}

export function addressesOf(urls) {
  return Array.from(everyEntry(urls), (entry) => entry.url);
}

export function* chaptersIn(sections, depth = 0) {
  for (const chapter of sections ?? []) {
    yield { chapter, depth };
    yield* chaptersIn(chapter.sections, depth + 1);
  }
}

export const pageOf = (address) => address.split('#')[0];

export function pageUpdates(listed, sections) {
  const kept = new Set();
  const found = new Map();
  for (const { chapter } of chaptersIn(sections)) kept.add(pageOf(chapter.source_url));
  for (const entry of everyEntry(listed)) {
    const url = pageOf(entry.url);
    if (!kept.has(url) && !found.get(url)) found.set(url, entry.title?.trim() || '');
  }
  return { newPages: [...found.keys()], pageTitles: [...found.values()] };
}

export function checkedSitemap(urls, excluded) {
  return (urls ?? []).flatMap((entry) => {
    const children = checkedSitemap(entry.sub_urls, excluded);
    if (excluded.has(entry.url)) {
      return children;
    }
    return [{ url: entry.url, title: entry.title ?? '', sub_urls: children }];
  });
}

function httpUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function addressesIn(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 1 && !httpUrl(words[0]) && words[0].includes('.')) {
    const url = httpUrl(`https://${words[0]}`);
    return url ? [url.href] : [];
  }
  return [...new Set(words.map(httpUrl).filter(Boolean).map((url) => url.href))];
}

export function sourceJson(source) {
  const sorted = Object.fromEntries(Object.entries(source)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted);
}

const sources = new WeakMap();

export function sourceOf(summary) {
  if (!summary) return null;
  if (!sources.has(summary)) {
    let source;
    try {
      source = JSON.parse(summary.source);
    } catch {}
    sources.set(summary, typeof source?.address === 'string' ? source : null);
  }
  return sources.get(summary);
}

export const searchWords = (query) => query.split(/\s+/).map((word) => word.replace(/"/g, '')).filter((word) => word.length >= 3);

export function missingText(missing) {
  let pages = 0;
  let images = 0;
  for (const { kind } of missing) {
    if (kind === 'page') pages++;
    if (kind === 'image') images++;
  }
  const parts = [];
  if (pages) parts.push(`${pages} page${pages === 1 ? '' : 's'} couldn't be read`);
  if (images) parts.push(`${images} image${images === 1 ? '' : 's'} didn't download`);
  return parts.length ? parts.join(' and ') : null;
}

export function detailsOf(summary) {
  const { title, author, publisher, description, lang_code } = summary;
  return { title, author, publisher, description, lang_code };
}

export function compareBooks({ added, title, primary }) {
  const dateSign = added === 'asc' ? 1 : -1;
  const titleSign = title === 'asc' ? 1 : -1;
  const titles = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const byDate = (a, b) => dateSign * (a.created_at - b.created_at);
  const byTitle = (a, b) => titleSign * titles.compare(a.title, b.title);
  return (a, b) => {
    if (title === 'off') return byDate(a, b) || dateSign * (a.id - b.id);
    if (added !== 'off' && primary === 'added') {
      return byDate(a, b) || byTitle(a, b) || dateSign * (a.id - b.id);
    }
    return byTitle(a, b) || byDate(a, b) || dateSign * (a.id - b.id);
  };
}
