// Persisted user preferences in `chrome.storage.local` (shared by the library
// page and service worker):
// - Per-book: custom CSS and source watch interval.
// - Per-site / defaults: default watch interval, muted sites, and site CSS.
// - Watch results: last check timestamp, newly discovered URLs, and last error.
// Site keys strip leading "www." and match subdomains.

import { sourceOf } from './books.js';

/** `{ [bookId]: { css, watchHours } }`. Unset `watchHours` inherits the default. */
const FOLDERS = 'libraryFolders';
const FILTERS = 'libraryFilters';
const BOOKS = 'bookPreferences';
/** `{ watchHours, muted: [site], css: { [site]: css } }`. */
const SOURCES = 'sourcePreferences';
/** `{ [bookId]: { checkedAt, newPages: [url], error } }` (written by the service worker). */
const WATCHED = 'watched';

/** True when using the shared local `rknit` library instead of browser storage. */
const SHARED = 'libraryShared';
/** Stashed per-book preferences for the inactive library (browser vs. shared)
 * so overlapping numeric book IDs between the two databases never collide. */
const OTHER_BOOKS = 'otherLibraryBookPreferences';

export const PREFERENCE_KEYS = [BOOKS, SOURCES];

const DEFAULT_SOURCES = { watchHours: 0, muted: [], css: {} };

/** Extracts a normalized domain (lowercase, without leading "www.") from a URL
 * or user-entered hostname, or returns null if invalid. */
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

/** Returns the normalized source site of `book`, or null if unavailable. */
export const siteOf = (book) => siteOfAddress(sourceOf(book)?.address);

/** Returns sorted, unique source sites across `books`. */
export const sitesOf = (books) => [...new Set(books.map(siteOf).filter(Boolean))].sort();

/** Returns true if `site` matches `setting` or is a subdomain of it. */
const covers = (setting, site) => site === setting || site.endsWith(`.${setting}`);

export async function readPreferences() {
  const stored = await chrome.storage.local.get([BOOKS, SOURCES, WATCHED, FOLDERS, FILTERS]);
  return {
    folders: stored[FOLDERS] ?? [],
    filters: stored[FILTERS] ?? {},
    books: stored[BOOKS] ?? {},
    sources: { ...DEFAULT_SOURCES, ...stored[SOURCES] },
    watched: stored[WATCHED] ?? {},
  };
}

/** Invokes `changed` whenever persisted preferences or watch results update. */
export function onPreferencesChange(changed) {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && [BOOKS, SOURCES, WATCHED, FOLDERS, FILTERS].some((key) => key in changes)) {
      changed(await readPreferences());
    }
  });
}

export async function isLibraryShared() {
  return (await chrome.storage.local.get(SHARED))[SHARED] === true;
}

/** Remaps per-book preferences after migrating books to the shared library
 * (`moved` maps old browser IDs to new shared IDs). When `shared` is true,
 * activates shared-library preferences and clears watch results; when false
 * (partial migration failure), keeps browser preferences active for unmoved books. */
export async function libraryShared(moved, shared) {
  const { [BOOKS]: own = {}, [OTHER_BOOKS]: others = {}, [WATCHED]: watched = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS, WATCHED]);
  const stays = (byId) => Object.fromEntries(Object.entries(byId).filter(([id]) => !(id in moved)));
  const there = { ...others, ...Object.fromEntries(Object.entries(own).filter(([id]) => id in moved).map(([id, set]) => [moved[id], set])) };
  await chrome.storage.local.set(shared
    ? { [SHARED]: true, [BOOKS]: there, [OTHER_BOOKS]: stays(own), [WATCHED]: {} }
    : { [BOOKS]: stays(own), [OTHER_BOOKS]: there, [WATCHED]: stays(watched) });
}

/** Switches back to browser-library preferences while stashing shared-library
 * preferences for later re-enabling. */
export async function libraryUnshared() {
  const { [BOOKS]: there = {}, [OTHER_BOOKS]: own = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS]);
  await chrome.storage.local.set({ [SHARED]: false, [BOOKS]: own, [OTHER_BOOKS]: there, [WATCHED]: {} });
}

/** Updates preferences for book `id` (`{ css }`, `{ watchHours }`; pass null
 * to clear a field and revert to the default). */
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

/** Deletes stored preferences for a removed book. */
export async function forgetBook(id) {
  await setBookPreferences(id, { css: null, watchHours: null, topics: null, folder: null, rank: null });
}

export async function setSourcePreferences(sources) {
  await chrome.storage.local.set({ [SOURCES]: { ...DEFAULT_SOURCES, ...sources } });
}

/** Saves (or clears, when null) the watch check record for book `id`. */
export async function setWatched(id, record) {
  const { [WATCHED]: watched = {} } = await chrome.storage.local.get(WATCHED);
  if (record) {
    watched[id] = record;
  } else {
    delete watched[id];
  }
  await chrome.storage.local.set({ [WATCHED]: watched });
}

/** Resets default/per-book watch intervals and muted sites while preserving
 * all custom site and book CSS. */
export async function resetWatching() {
  const { [BOOKS]: books = {}, [OTHER_BOOKS]: others = {}, [SOURCES]: sources = {} } = await chrome.storage.local.get([BOOKS, OTHER_BOOKS, SOURCES]);
  const withoutWatching = (byId) => Object.fromEntries(Object.entries(byId).map(([id, { watchHours, ...kept }]) => [id, kept]).filter(([, set]) => Object.keys(set).length));
  await chrome.storage.local.set({
    [BOOKS]: withoutWatching(books), [OTHER_BOOKS]: withoutWatching(others), [SOURCES]: { ...DEFAULT_SOURCES, css: sources.css ?? {} },
  });
}

/** Clears all per-book preferences and watch results after deleting all books. */
export async function forgetBooks() {
  await chrome.storage.local.remove([BOOKS, OTHER_BOOKS, WATCHED, FOLDERS, FILTERS]);
}

/** Returns the custom CSS configured for `site` (matching the most specific
 * domain rule). */
export function siteCssOf(site, sources) {
  const [, css] = Object.entries(sources.css)
    .filter(([setting]) => site && covers(setting, site))
    .sort(([a], [b]) => b.length - a.length)[0] ?? [];
  return css ?? '';
}

/** Returns the effective custom CSS for `book` (per-book override, else site CSS). */
export function cssOf(book, preferences) {
  return preferences.books[book.id]?.css || siteCssOf(siteOf(book), preferences.sources);
}

export const isMuted = (site, sources) => Boolean(site) && sources.muted.some((setting) => covers(setting, site));

/** Returns the effective watch interval in hours for `book` (per-book override,
 * else default unless the site is muted; 0 means never). */
function watchHoursOf(book, preferences) {
  const own = preferences.books[book.id]?.watchHours;
  if (own !== undefined) {
    return own;
  }
  return isMuted(siteOf(book), preferences.sources) ? 0 : preferences.sources.watchHours;
}

/** Returns the next scheduled check timestamp (Unix seconds) for `book`, or
 * null if watching is disabled or the book has no source URL. */
export function nextCheckOf(book, preferences) {
  const hours = watchHoursOf(book, preferences);
  if (!hours || !sourceOf(book)) {
    return null;
  }
  const checked = preferences.watched[book.id]?.checkedAt ?? 0;
  return Math.max(book.created_at, checked) + hours * 3600;
}

/** Returns true if a default or per-book watch interval is enabled. */
export const isWatching = (preferences) => preferences.sources.watchHours > 0
  || Object.values(preferences.books).some((book) => book.watchHours > 0);

/** Returns the list of newly discovered page URLs recorded for `book`. */
export const newPagesOf = (book, preferences) => preferences.watched[book.id]?.newPages ?? [];

/** Formats a watch interval in hours (for example, "every 6 hours", "every day"). */
export function describeInterval(hours) {
  if (!hours) {
    return 'never';
  }
  if (hours % 24 === 0) {
    return hours === 24 ? 'every day' : `every ${hours / 24} days`;
  }
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
}

// Write all siblings' new ranks together and retain unrelated per-book settings.
export async function organize(change) {
  await navigator.locks.request('library-organization', async () => {
    const preferences = await readPreferences();
    change(preferences);
    await chrome.storage.local.set({
      [BOOKS]: preferences.books, [FOLDERS]: preferences.folders, [FILTERS]: preferences.filters,
    });
  });
}
