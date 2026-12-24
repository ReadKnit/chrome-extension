export function totalCount(urls) {
  return (urls ?? []).reduce((count, entry) => count + 1 + totalCount(entry.sub_urls), 0);
}

export function addressesOf(urls) {
  return (urls ?? []).flatMap((entry) => [entry.url, ...addressesOf(entry.sub_urls)]);
}

export function* chaptersIn(sections, depth = 0) {
  for (const chapter of sections ?? []) {
    yield { chapter, depth };
    yield* chaptersIn(chapter.sections, depth + 1);
  }
}

export function pageUpdates(listed, sections) {
  const page = (address) => address.split('#')[0];
  const kept = new Set();
  const found = new Map();
  function visit(entries) {
    for (const entry of entries ?? []) {
      const url = page(entry.url);
      if (!kept.has(url) && !found.get(url)) found.set(url, entry.title?.trim() || '');
      visit(entry.sub_urls);
    }
  }
  for (const { chapter } of chaptersIn(sections)) kept.add(page(chapter.source_url));
  visit(listed);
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

export function sourceOf(summary) {
  try {
    const source = JSON.parse(summary.source);
    return source && typeof source.address === 'string' ? source : null;
  } catch {
    return null;
  }
}

export const searchWords = (query) => query.split(/\s+/).map((word) => word.replace(/"/g, '')).filter((word) => word.length >= 3);

export function missingText(missing) {
  const count = (kind, name) => {
    const n = missing.filter((item) => item.kind === kind).length;
    return n > 0 ? `${n} ${name}${n === 1 ? '' : 's'}` : null;
  };
  const parts = [
    count('page', 'page') && `${count('page', 'page')} couldn't be read`,
    count('image', 'image') && `${count('image', 'image')} didn't download`,
  ].filter(Boolean);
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
