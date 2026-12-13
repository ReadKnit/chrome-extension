// Book helpers shared across UI screens, matching the Mac app: book source
// metadata, selected table-of-contents entries, URL parsing, and missing-item
// summaries.

/** Returns the total number of pages in a table of contents, including nested
 * entries. */
export function totalCount(urls) {
  return (urls ?? []).reduce((count, entry) => count + 1 + totalCount(entry.sub_urls), 0);
}

/** Returns every URL in a table of contents, including nested entries. */
export function addressesOf(urls) {
  return (urls ?? []).flatMap((entry) => [entry.url, ...addressesOf(entry.sub_urls)]);
}

/** Returns only checked entries to fetch, preserving nesting. Checked children
 * of an unchecked entry are promoted to its position. */
export function checkedSitemap(urls, excluded) {
  return (urls ?? []).flatMap((entry) => {
    const children = checkedSitemap(entry.sub_urls, excluded);
    if (excluded.has(entry.url)) {
      return children;
    }
    return [{ url: entry.url, title: entry.title ?? '', sub_urls: children }];
  });
}

/** Parses `text` as an HTTP(S) URL, or returns null if invalid. */
function httpUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Extracts deduplicated HTTP(S) URLs from whitespace-separated `text`.
 * A bare hostname (for example, "javascript.info") defaults to https://. */
export function addressesIn(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 1 && !httpUrl(words[0]) && words[0].includes('.')) {
    const url = httpUrl(`https://${words[0]}`);
    return url ? [url.href] : [];
  }
  return [...new Set(words.map(httpUrl).filter(Boolean).map((url) => url.href))];
}

/** Serializes a book's source metadata to JSON so Refetch can repeat the same
 * fetch steps. Fields:
 * - `address`: starting page where the table of contents was discovered.
 * - `toc` and `toc_label`: candidate discovery source and label.
 * - `links`: explicit link list when pages were added manually rather than discovered.
 * - `picked`: CSS selectors of page sections selected via Pick in Page.
 * - `includes_address`: whether `address` itself is included in the book.
 * - `arranged`: pages in the user's custom order, including added links.
 * - `excluded`: unchecked page URLs.
 * - `follow_internal_links`: whether to follow same-site links.
 * Uses snake_case with sorted keys to match the Mac app. */
export function sourceJson(source) {
  const sorted = Object.fromEntries(Object.entries(source)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted);
}

/** Parses the stored source metadata from a book summary, or returns null. */
export function sourceOf(summary) {
  try {
    const source = JSON.parse(summary.source);
    return source && typeof source.address === 'string' ? source : null;
  } catch {
    return null;
  }
}

/** Extracts unquoted search terms of at least three characters from `query`. */
export const searchWords = (query) => query.split(/\s+/).map((word) => word.replace(/"/g, '')).filter((word) => word.length >= 3);

/** Returns a user-facing summary of missing items (for example,
 * "1 page couldn't be read and 3 images didn't download"), or null if none. */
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

/** Extracts the user-editable metadata fields of a book for engine updates. */
export function detailsOf(summary) {
  const { title, author, publisher, description, lang_code } = summary;
  return { title, author, publisher, description, lang_code };
}
