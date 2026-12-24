import { h } from './dom.js';
import { svg as icon } from './icons.js';
import { siteHue } from './cover.js';
import { siteOf } from './preferences.js';
import { compareBooks, sourceOf } from './books.js';

export const SORT = 'librarySort';
export const NEXT = { off: 'asc', asc: 'desc', desc: 'off' };

export function readSort() {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT));
    if (saved.key === 'manual') return { added: 'off', title: 'off' };
    if (saved.key === 'added' || saved.key === 'title') {
      return { added: 'off', title: 'off', [saved.key]: saved.descending ? 'desc' : 'asc' };
    }
    if (Object.hasOwn(NEXT, saved.added) && Object.hasOwn(NEXT, saved.title)) return saved;
  } catch {}
  return { added: 'desc', title: 'off' };
}

export function collectionNames(books, preferences) {
  const names = books.map(({ id }) => preferences.books[id]?.collection).filter(Boolean);
  const rank = (name) => preferences.collections[name]?.rank ?? Infinity;
  return [...new Set([...Object.keys(preferences.collections), ...names])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function byBookRank(preferences) {
  const rank = ({ id }) => preferences.books[id]?.rank ?? Infinity;
  return (a, b) => rank(a) - rank(b);
}

export function groupBooks(books, preferences, sort = readSort()) {
  const groups = new Map([...collectionNames(books, preferences), ''].map((name) => [name, []]));
  for (const book of books) groups.get(preferences.books[book.id]?.collection ?? '').push(book);
  const compare = sort.added === 'off' && sort.title === 'off' ? byBookRank(preferences) : compareBooks(sort);
  for (const group of groups.values()) group.sort(compare);
  return groups;
}

const BOOK = icon('<g stroke="none"><rect x="2" y=".5" width="12" height="15" rx="2" fill="currentColor"/><path d="M4 1v14" stroke="white" opacity=".28"/><path d="M5 1v14" stroke="black" opacity=".28"/><path d="M9 .5h3V7l-1.5-1.3L9 7z" fill="#fff7df"/></g>', 1.4);

export function bookIcon(book, site = siteOf(book)) {
  const icon = h('span.book-icon', { innerHTML: BOOK, title: site });
  if (site) icon.style.setProperty('--site-hue', siteHue(site));
  const favicon = sourceOf(book)?.favicon;
  if (typeof favicon === 'string' && favicon.startsWith('data:image/png;base64,')) {
    const image = h('img', { alt: '', onload: () => icon.replaceChildren(image) });
    image.draggable = false;
    image.src = favicon;
  }
  return icon;
}
