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

export async function mcpAccess(method, collection) {
  const { mcpSharing, bookPreferences = {}, mcpDisabled = [] } =
    await chrome.storage.local.get(['mcpSharing', 'bookPreferences', 'mcpDisabled']);
  if (mcpDisabled.includes(method)) throw new Error('This tool is disabled in Settings → MCP.');
  const allowed = mcpSharing === undefined || mcpSharing?.selected === false
    ? null : [...sharedIds(mcpSharing, bookPreferences)];
  if ((method === 'search' || method === 'list_documents') && collection != null) {
    const candidates = allowed ?? Object.keys(bookPreferences).map(Number);
    const members = candidates.filter((id) => collection && bookPreferences[id]?.collection === collection);
    return { allowed: members, bookPreferences };
  }
  return { allowed, bookPreferences };
}

export function sharedCollections(books, preferences) {
  const groups = new Map();
  for (const { id } of books) {
    const name = preferences[id]?.collection;
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(id);
  }
  return Array.from(groups, ([name, document_ids]) => ({ name, document_ids }));
}
