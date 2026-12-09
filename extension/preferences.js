// The user's preferences for the books. They are stored in the extension's
// storage, where the library page and the service worker read them.
// - For each book: its Custom CSS, and how often its source is watched for
//   new pages.
// - For the sources: how often they are watched by default, the sites
//   excluded from that default (muted), and each site's default CSS.
// - The results of watching: when each book's source was last checked, and
//   the pages it lists that the book does not have.
// A book's site is the host of its source, without "www.". A site that the
// user sets also covers its subdomains.

import { sourceOf } from './books.js';

/** `{ [book id]: { css, watchHours } }`. A book with no interval of its own
 * (`watchHours` unset) follows the default. */
const BOOKS = 'bookPreferences';
/** `{ watchHours, muted: [site], css: { [site]: css } }` */
const SOURCES = 'sourcePreferences';
/** `{ [book id]: { checkedAt, newPages: [address], error } }`. Only the
 * service worker writes it */
const WATCHED = 'watched';

/** Whether the library is the one shared with ReadKnit on this computer,
 * instead of the browser's own */
const SHARED = 'libraryShared';
/** The book preferences of the library that is not in use, in the format
 * of `BOOKS`, kept until that library is in use again. They are stored
 * separately because an id identifies one book in the browser's library
 * and a different book in the shared one */
const OTHER_BOOKS = 'otherLibraryBookPreferences';

export const PREFERENCE_KEYS = [BOOKS, SOURCES];

const DEFAULT_SOURCES = { watchHours: 0, muted: [], css: {} };

/** Returns the site of a URL or of what the user typed
 * ("https://www.a.org/x", "A.org"): its host, without "www.". Returns null
 * when the text names no site. */
export function siteOfAddress(text) {
  const trimmed = String(text ?? '').trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`).hostname;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host) ? host.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/** Returns the site a book's pages came from, or null for a book that
 * records none. */
export const siteOf = (book) => siteOfAddress(sourceOf(book)?.address);

/** Returns the sites of `books`, sorted and without duplicates. */
export const sitesOf = (books) => [...new Set(books.map(siteOf).filter(Boolean))].sort();

/** Returns whether `site` is `setting` or one of its subdomains. */
const covers = (setting, site) => site === setting || site.endsWith(`.${setting}`);

export async function readPreferences() {
  const stored = await chrome.storage.local.get([BOOKS, SOURCES, WATCHED]);
  return {
    books: stored[BOOKS] ?? {},
    sources: { ...DEFAULT_SOURCES, ...stored[SOURCES] },
    watched: stored[WATCHED] ?? {},
  };
}

/** Calls `changed` with the preferences when the user's settings, or the
 * results of watching, change. */
export function onPreferencesChange(changed) {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && [BOOKS, SOURCES, WATCHED].some((key) => key in changes)) {
      changed(await readPreferences());
    }
  });
}

export async function isLibraryShared() {
  return (await chrome.storage.local.get(SHARED))[SHARED] === true;
}

/** Handles the library having been shared, or sharing having stopped at a
 * book that could not be moved (`shared` false). The preferences of the
 * moved books are moved to the shared library's preferences. `moved` maps
 * each book's previous id to its id in the shared library. Once the
 * library is shared, the shared library's preferences are the ones in use,
 * and the results of watching are discarded, to be found again. */
export async function libraryShared(moved, shared) {
  const { [BOOKS]: own = {}, [OTHER_BOOKS]: others = {}, [WATCHED]: watched = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS, WATCHED]);
  const stays = (byId) => Object.fromEntries(Object.entries(byId).filter(([id]) => !(id in moved)));
  const there = { ...others, ...Object.fromEntries(Object.entries(own).filter(([id]) => id in moved).map(([id, set]) => [moved[id], set])) };
  await chrome.storage.local.set(shared
    ? { [SHARED]: true, [BOOKS]: there, [OTHER_BOOKS]: stays(own), [WATCHED]: {} }
    : { [BOOKS]: stays(own), [OTHER_BOOKS]: there, [WATCHED]: stays(watched) });
}

/** Handles the library being the browser's own again. Its books'
 * preferences are in use, and the shared library's are kept for when the
 * library is shared again. */
export async function libraryUnshared() {
  const { [BOOKS]: there = {}, [OTHER_BOOKS]: own = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS]);
  await chrome.storage.local.set({ [SHARED]: false, [BOOKS]: own, [OTHER_BOOKS]: there, [WATCHED]: {} });
}

/** Changes the preferences of book `id`: `{ css }`, `{ watchHours }`
 * (null to follow the default again). */
export async function setBookPreferences(id, patch) {
  const { [BOOKS]: books = {} } = await chrome.storage.local.get(BOOKS);
  const book = Object.fromEntries(Object.entries({ ...books[id], ...patch })
    .filter(([, value]) => value !== null && value !== undefined && value !== ''));
  if (Object.keys(book).length) {
    books[id] = book;
  } else {
    delete books[id];
  }
  await chrome.storage.local.set({ [BOOKS]: books });
}

/** Removes the preferences of book `id`, once the book is deleted. */
export async function forgetBook(id) {
  await setBookPreferences(id, { css: null, watchHours: null });
}

export async function setSourcePreferences(sources) {
  await chrome.storage.local.set({ [SOURCES]: { ...DEFAULT_SOURCES, ...sources } });
}

/** Stores the result of a check of the source of book `id`. Null removes
 * it. */
export async function setWatched(id, record) {
  const { [WATCHED]: watched = {} } = await chrome.storage.local.get(WATCHED);
  if (record) {
    watched[id] = record;
  } else {
    delete watched[id];
  }
  await chrome.storage.local.set({ [WATCHED]: watched });
}

/** Resets the watching settings to their defaults: how often sources are
 * checked (the default interval and each book's own), and the muted sites.
 * The CSS set for a site or a book is not a watching setting, and is kept. */
export async function resetWatching() {
  const { [BOOKS]: books = {}, [OTHER_BOOKS]: others = {}, [SOURCES]: sources = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS, SOURCES]);
  const styled = (byId) => Object.fromEntries(Object.entries(byId).filter(([, set]) => set.css).map(([id, { css }]) => [id, { css }]));
  await chrome.storage.local.set({
    [BOOKS]: styled(books), [OTHER_BOOKS]: styled(others), [SOURCES]: { ...DEFAULT_SOURCES, css: sources.css ?? {} },
  });
}

/** Removes the preferences of every book and the results of watching them,
 * once all books are deleted. */
export async function forgetBooks() {
  await chrome.storage.local.remove([BOOKS, OTHER_BOOKS, WATCHED]);
}

/** Returns the CSS set for `site`: that of the most specific site setting
 * that covers it. */
export function siteCssOf(site, sources) {
  const [, css] = Object.entries(sources.css)
    .filter(([setting]) => site && covers(setting, site))
    .sort(([a], [b]) => b.length - a.length)[0] ?? [];
  return css ?? '';
}

/** Returns the CSS applied on top of the reader stylesheet for `book`: its
 * own, or otherwise its site's. */
export function cssOf(book, preferences) {
  return preferences.books[book.id]?.css || siteCssOf(siteOf(book), preferences.sources);
}

export const isMuted = (site, sources) => Boolean(site) && sources.muted.some((setting) => covers(setting, site));

/** Returns the interval, in hours, at which the source of `book` is
 * checked: its own interval, or otherwise the default unless its site is
 * muted. Returns 0 for never. */
function watchHoursOf(book, preferences) {
  const own = preferences.books[book.id]?.watchHours;
  if (own !== undefined) {
    return own;
  }
  return isMuted(siteOf(book), preferences.sources) ? 0 : preferences.sources.watchHours;
}

/** Returns when the source of `book` is checked next, in seconds since
 * 1970: one interval after the book was last fetched or checked. Returns
 * null for never. */
export function nextCheckOf(book, preferences) {
  const hours = watchHoursOf(book, preferences);
  if (!hours || !sourceOf(book)) {
    return null;
  }
  const checked = preferences.watched[book.id]?.checkedAt ?? 0;
  return Math.max(book.created_at, checked) + hours * 3600;
}

/** Returns whether any book's source may be watched. None is watched while
 * no interval is set. */
export const isWatching = (preferences) => preferences.sources.watchHours > 0
  || Object.values(preferences.books).some((book) => book.watchHours > 0);

/** Returns the pages that the source of `book` lists and the book does not
 * have, as last found. */
export const newPagesOf = (book, preferences) => preferences.watched[book.id]?.newPages ?? [];

/** Returns a description of an interval: "every 6 hours", "every day",
 * "every 3 days". */
export function describeInterval(hours) {
  if (!hours) {
    return 'never';
  }
  if (hours % 24 === 0) {
    return hours === 24 ? 'every day' : `every ${hours / 24} days`;
  }
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
}
