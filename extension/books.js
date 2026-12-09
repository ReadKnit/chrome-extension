// Book helpers shared by the screens, matching the Mac app: a book's source,
// the pages selected from a table of contents, the URLs in a text, and what
// a book is missing.

/** Returns the number of pages a table of contents lists, including nested
 * ones. */
export function totalCount(urls) {
  return (urls ?? []).reduce((count, entry) => count + 1 + totalCount(entry.sub_urls), 0);
}

/** Returns every URL a table of contents lists, including nested ones. */
export function addressesOf(urls) {
  return (urls ?? []).flatMap((entry) => [entry.url, ...addressesOf(entry.sub_urls)]);
}

/** Returns the checked entries as the pages to fetch, with their nesting.
 * A checked entry under an unchecked one takes the place of the unchecked
 * entry. */
export function checkedSitemap(urls, excluded) {
  return (urls ?? []).flatMap((entry) => {
    const children = checkedSitemap(entry.sub_urls, excluded);
    if (excluded.has(entry.url)) {
      return children;
    }
    return [{ url: entry.url, title: entry.title ?? '', sub_urls: children }];
  });
}

/** Returns `text` as an http(s) URL, or null if it is not one. */
function httpUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Returns the http(s) URLs in `text`, one per word or line, without
 * duplicates. A bare host name ("javascript.info") is treated as https. */
export function addressesIn(text) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 1 && !httpUrl(words[0]) && words[0].includes('.')) {
    const url = httpUrl(`https://${words[0]}`);
    return url ? [url.href] : [];
  }
  return [...new Set(words.map(httpUrl).filter(Boolean).map((url) => url.href))];
}

/** Returns the JSON of a book's source. The source is stored with the book
 * so that Refetch can repeat the same steps from the start. Its fields:
 * - `address`: the page where the table of contents was found.
 * - `toc` and `toc_label`: how it was found (a candidate's source and
 *   label).
 * - `links`: the links themselves, when they were given rather than found.
 * - `picked`: the CSS selectors of the parts of the page where the links
 *   were picked.
 * - `excluded`: the unchecked pages.
 * - `follow_internal_links`.
 * The format matches the Mac app's: snake_case, with sorted keys. */
export function sourceJson(source) {
  const sorted = Object.fromEntries(Object.entries(source)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted);
}

/** Returns the source stored with a book, or null if the book has none. */
export function sourceOf(summary) {
  try {
    const source = JSON.parse(summary.source);
    return source && typeof source.address === 'string' ? source : null;
  } catch {
    return null;
  }
}

/** Returns the words of `query` that a search matches chapters by: the words
 * of three letters or more, without their quotes. */
export const searchWords = (query) => query.split(/\s+/).map((word) => word.replace(/"/g, '')).filter((word) => word.length >= 3);

/** Returns a user-facing description of what a book is missing, such as
 * "1 page couldn't be read and 3 images didn't download". Returns null when
 * nothing is missing. */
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

/** Returns the user-editable details of a book, in the form the engine
 * accepts to change them. */
export function detailsOf(summary) {
  const { title, author, publisher, description, lang_code } = summary;
  return { title, author, publisher, description, lang_code };
}
