import { sourceOf } from './books.js';

const BOOKS = 'bookPreferences';
export const TOP_LEVEL = 'Top level';
const COLLECTIONS = 'collectionPreferences';
const SOURCES = 'sourcePreferences';
export const WATCHED = 'watched';
const AUTO_HIDE = 'autoHideTitleBar';

export const PREFERENCE_KEYS = [BOOKS, SOURCES];

const DEFAULT_SOURCES = { watchHours: 0, muted: [], css: {} };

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

export const siteOf = (book) => siteOfAddress(sourceOf(book)?.address);

export const sitesOf = (books) => [...new Set(books.map(siteOf).filter(Boolean))].sort();

const covers = (setting, site) => site === setting || site.endsWith(`.${setting}`);

export async function readPreferences() {
  const stored = await chrome.storage.local.get([BOOKS, COLLECTIONS, SOURCES, WATCHED, AUTO_HIDE, 'libraryShared', 'otherLibraryBookPreferences']);
  if (stored.libraryShared) {
    stored[BOOKS] = stored.otherLibraryBookPreferences ?? {};
    stored[WATCHED] = {};
    await chrome.storage.local.set({ [BOOKS]: stored[BOOKS], [WATCHED]: {}, libraryShared: false });
  }
  return {
    autoHideTitleBar: stored[AUTO_HIDE] ?? true,
    books: stored[BOOKS] ?? {},
    collections: stored[COLLECTIONS] ?? {},
    sources: { ...DEFAULT_SOURCES, ...stored[SOURCES] },
    watched: stored[WATCHED] ?? {},
  };
}

export function onPreferencesChange(changed) {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && [BOOKS, COLLECTIONS, SOURCES, WATCHED, AUTO_HIDE].some((key) => key in changes)) {
      changed(await readPreferences());
    }
  });
}

export async function setCollectionCollapsed(name, collapsed) {
  const { [COLLECTIONS]: collections = {} } = await chrome.storage.local.get(COLLECTIONS);
  await chrome.storage.local.set({
    [COLLECTIONS]: { ...collections, [name]: { rank: collections[name]?.rank, collapsed } },
  });
}

export async function saveCollectionOrder(names) {
  const { [COLLECTIONS]: collections = {} } = await chrome.storage.local.get(COLLECTIONS);
  const ordered = Object.fromEntries(names.map((name, rank) => [name, { rank, collapsed: Boolean(collections[name]?.collapsed) }]));
  await chrome.storage.local.set({ [COLLECTIONS]: { ...collections, ...ordered } });
}

export async function renameCollection(name, next) {
  if (next.toLowerCase() === TOP_LEVEL.toLowerCase()) throw new Error('Choose a different collection name.');
  const { [BOOKS]: books = {}, [COLLECTIONS]: collections = {}, mcpSharing } =
    await chrome.storage.local.get([BOOKS, COLLECTIONS, 'mcpSharing']);
  const names = [...Object.keys(collections), ...Object.values(books).map((book) => book.collection)];
  if (names.some((other) => other && other !== name && other.toLowerCase() === next.toLowerCase())) {
    throw new Error('A collection with this name already exists.');
  }
  for (const book of Object.values(books)) {
    if (book.collection === name) book.collection = next;
  }
  const settings = Object.hasOwn(collections, name) ? collections[name] : {};
  delete collections[name];
  const updates = { [BOOKS]: books, [COLLECTIONS]: { ...collections, [next]: settings } };
  if (mcpSharing?.collections?.includes(name)) {
    updates.mcpSharing = { ...mcpSharing, collections: mcpSharing.collections.map((item) => item === name ? next : item) };
  }
  await chrome.storage.local.set(updates);
}

// Older collections may exist only on their member books. Record their names
// before a move or deletion can remove the last reference.
async function saveBooks(books, names) {
  const updates = { [BOOKS]: books };
  const keep = [...new Set(names.filter(Boolean))];
  if (keep.length) {
    const { [COLLECTIONS]: collections = {} } = await chrome.storage.local.get(COLLECTIONS);
    const missing = keep.filter((name) => !Object.hasOwn(collections, name));
    if (missing.length) {
      updates[COLLECTIONS] = { ...collections, ...Object.fromEntries(missing.map((name) => [name, {}])) };
    }
  }
  await chrome.storage.local.set(updates);
}

export async function removeCollection(name, topLevel = [], existing = null) {
  const { [BOOKS]: books = {}, [COLLECTIONS]: collections = {}, mcpSharing } =
    await chrome.storage.local.get([BOOKS, COLLECTIONS, 'mcpSharing']);
  const live = existing ? new Set(existing.map(Number)) : null;
  let pruned = false;
  if (live) {
    for (const [id, book] of Object.entries(books)) {
      if (!live.has(Number(id)) && book.collection === name) {
        delete books[id];
        pruned = true;
      }
    }
  }
  topLevel.forEach((id, rank) => {
    const book = books[id] ??= {};
    if (book.collection === name) delete book.collection;
    if (!book.collection) book.rank = rank;
  });
  if (Object.values(books).some((book) => book.collection === name)) {
    throw new Error(`“${name}” still contains books.`);
  }
  delete collections[name];
  const updates = { [COLLECTIONS]: collections };
  if (mcpSharing?.collections?.includes(name)) {
    updates.mcpSharing = { ...mcpSharing, collections: mcpSharing.collections.filter((item) => item !== name) };
  }
  if (topLevel.length || pruned) updates[BOOKS] = books;
  await chrome.storage.local.set(updates);
}

export async function setBookPreferences(id, patch) {
  const { [BOOKS]: books = {} } = await chrome.storage.local.get(BOOKS);
  const previous = books[id]?.collection;
  const book = Object.fromEntries(Object.entries({ ...books[id], ...patch })
    .filter(([, value]) => value !== null && value !== undefined && value !== ''));
  if (Object.keys(book).length) {
    books[id] = book;
  } else {
    delete books[id];
  }
  await saveBooks(books, [previous]);
}

export async function forgetBook(id) {
  await setWatched(id, null);
  await setBookPreferences(id, { css: null, watchHours: null, hideMissing: null, rank: null, collection: null });
}

export async function saveBookOrder(ids, moved, collection) {
  const { [BOOKS]: books = {} } = await chrome.storage.local.get(BOOKS);
  const previous = Array.from(moved, (id) => books[id]?.collection);
  ids.forEach((id, rank) => { (books[id] ??= {}).rank = rank; });
  for (const id of moved) {
    if (collection) books[id].collection = collection;
    else delete books[id].collection;
  }
  await saveBooks(books, [...previous, collection]);
  return books;
}

export async function saveSettings(sources, autoHideTitleBar) {
  await chrome.storage.local.set({ [SOURCES]: { ...DEFAULT_SOURCES, ...sources }, [AUTO_HIDE]: autoHideTitleBar });
}

export async function setWatched(id, record) {
  const { [WATCHED]: watched = {} } = await chrome.storage.local.get(WATCHED);
  if (record) {
    watched[id] = record;
  } else {
    delete watched[id];
  }
  await chrome.storage.local.set({ [WATCHED]: watched });
}

export async function resetPreferences() {
  await chrome.storage.local.remove('mcpAssistant');
  const { [BOOKS]: books = {}, [SOURCES]: sources = {} } = await chrome.storage.local.get([BOOKS, SOURCES]);
  const kept = Object.fromEntries(Object.entries(books).map(([id, { watchHours, ...rest }]) => [id, rest])
    .filter(([, record]) => Object.keys(record).length));
  await chrome.storage.local.set({
    [AUTO_HIDE]: true, [BOOKS]: kept, [SOURCES]: { ...DEFAULT_SOURCES, css: sources.css ?? {} },
  });
}

export async function forgetBooks() {
  // A recreated database can reuse document IDs.
  const { [BOOKS]: books = {}, mcpSharing } = await chrome.storage.local.get([BOOKS, 'mcpSharing']);
  if (mcpSharing) await chrome.storage.local.set({ mcpSharing: { ...mcpSharing, ids: [] } });
  await saveBooks({}, Object.values(books).map((book) => book.collection));
  await chrome.storage.local.remove([BOOKS, WATCHED]);
}

export function siteCssOf(site, sources) {
  const [, css] = Object.entries(sources.css)
    .filter(([setting]) => site && covers(setting, site))
    .sort(([a], [b]) => b.length - a.length)[0] ?? [];
  return css ?? '';
}

export function cssOf(book, preferences) {
  return preferences.books[book.id]?.css || siteCssOf(siteOf(book), preferences.sources);
}

export const isMuted = (site, sources) => Boolean(site) && sources.muted.some((setting) => covers(setting, site));

function watchHoursOf(book, preferences) {
  const own = preferences.books[book.id]?.watchHours;
  if (own !== undefined) {
    return own;
  }
  return isMuted(siteOf(book), preferences.sources) ? 0 : preferences.sources.watchHours;
}

export function nextCheckOf(book, preferences) {
  const hours = watchHoursOf(book, preferences);
  if (!hours || !sourceOf(book)) {
    return null;
  }
  const checked = preferences.watched[book.id]?.checkedAt ?? 0;
  return Math.max(book.created_at, checked) + hours * 3600;
}

export const isWatching = (preferences) => preferences.sources.watchHours > 0
  || Object.values(preferences.books).some((book) => book.watchHours > 0);

export const newPagesOf = (book, preferences) => preferences.watched[book.id]?.newPages ?? [];

export function describeInterval(hours) {
  if (!hours) {
    return 'never';
  }
  if (hours % 24 === 0) {
    return hours === 24 ? 'every day' : `every ${hours / 24} days`;
  }
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
}
