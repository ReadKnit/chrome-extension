// A full collection follows membership. A partial one grants access by book ID.
export function sharedIds({ ids = [], collections = [] }, books) {
  const shared = new Set(ids);
  const names = new Set(collections);
  for (const [id, book] of Object.entries(books)) {
    if (book.collection && names.has(book.collection)) shared.add(Number(id));
  }
  return shared;
}

export function selectionFor(groups, checked, empty) {
  const ids = [];
  const collections = [];
  for (const [name, books] of groups) {
    const picked = books.filter(({ id }) => checked.has(id));
    if (name && (books.length ? picked.length === books.length : empty.has(name))) {
      collections.push(name);
    } else {
      ids.push(...picked.map(({ id }) => id));
    }
  }
  return { selected: true, ids, collections };
}

export async function mcpAccess() {
  const { mcpSharing, bookPreferences = {} } = await chrome.storage.local.get(['mcpSharing', 'bookPreferences']);
  if (mcpSharing === undefined || mcpSharing?.selected === false) return null;
  return [...sharedIds(mcpSharing, bookPreferences)];
}
