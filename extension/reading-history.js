// A per-book bookmark survives eviction from the short list of recent pages.
// Synchronous storage lets a closing tab flush the last scroll without a worker.
const RECENT = 'recentPages';
const PREFIX = 'readingPosition:';
const bookmark = book => PREFIX + book;
export const isReadingKey = key => key === RECENT || key.startsWith(PREFIX);
export const savedPercent = book => read(bookmark(book))?.percent;

export function onReadingChange(update) {
  window.addEventListener('storage', ({ key }) => {
    if (!key?.startsWith(PREFIX)) return;
    const book = Number(key.slice(PREFIX.length));
    update(book, savedPercent(book));
  });
}

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

export function recentPages() {
  const saved = read(RECENT);
  return Array.isArray(saved) ? saved.filter(page => page && typeof page.title === 'string') : [];
}

export function resumePlace(book, chapters, place) {
  // Explicit chapter links, search hits and history entries have their own destinations.
  if (place.chapter != null && !place.source) return place;
  const saved = place.source ? place : read(bookmark(book));
  if (!saved || !Number.isFinite(saved.scroll)) return place;
  const row = chapters.find(({ chapter }) => saved.source
    ? chapter.source_url === saved.source : chapter.display_order === saved.chapter);
  if (!row) return { book };
  return { book, chapter: row.chapter.display_order, scroll: saved.scroll };
}

export function rememberPage(book, chapter, scroll, percent) {
  const page = { book, chapter: chapter.display_order, source: chapter.source_url, scroll, title: chapter.title };
  const others = recentPages().filter(old => old.book !== book ||
    (page.source ? old.source !== page.source : old.chapter !== page.chapter));
  try {
    localStorage.setItem(bookmark(book), JSON.stringify({ ...page, percent }));
    localStorage.setItem(RECENT, JSON.stringify([page, ...others.slice(0, 19)]));
  } catch {
    // A full storage quota must not interrupt reading or navigation.
  }
}

export function forgetReading(ids) {
  if (!ids) {
    for (const key of Object.keys(localStorage).filter(isReadingKey)) localStorage.removeItem(key);
    return;
  }
  for (const id of ids) localStorage.removeItem(bookmark(id));
  localStorage.setItem(RECENT, JSON.stringify(recentPages().filter(page => !ids.includes(page.book))));
}
