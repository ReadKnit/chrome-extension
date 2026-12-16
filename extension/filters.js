// The sidebar and the native sharing preview use the same query language.
// Union values within a facet, intersect facets, AND full-text words.
export const normalize = (value) => value.trim().toLowerCase();

export function ancestors(folders, parent) {
  const result = [];
  while (parent) {
    const folder = folders.find((item) => item.id === parent);
    if (!folder || result.includes(folder)) break;
    result.push(folder);
    parent = folder.parent;
  }
  return result;
}

export function parseFilter(query, saved = {}) {
  const filter = { topic: new Set(), collection: new Set(), text: '' };
  const expanded = new Set();
  function add(expression, stack = []) {
    let facet;
    const parts = expression.split(',').map((part) => part.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.startsWith('@')) {
        const key = normalize(part.slice(1));
        if (!Object.hasOwn(saved, key)) throw new Error('Unknown filter @' + key);
        if (stack.includes(key)) throw new Error('Circular reference to @' + key);
        if (!expanded.has(key)) {
          add(saved[key], [...stack, key]);
          expanded.add(key);
        }
        facet = null;
        continue;
      }
      const match = /^(topics?|collections?|text)\s*:\s*(.*)$/i.exec(part);
      if (match) facet = normalize(match[1]).replace(/s$/, '');
      const kind = facet || (parts.length > 1 ? 'topic' : 'text');
      const value = match ? match[2] : part;
      if (!value) throw new Error('Enter a value for ' + kind + '.');
      if (kind === 'text') filter.text = (filter.text + ' ' + value).trim();
      else filter[kind].add(normalize(value));
    }
  }
  add(query);
  return filter;
}

export function matches(book, { folders, books }, filter) {
  const record = books[book.id] ?? {};
  return (!filter.topic.size || record.topics?.some((topic) => filter.topic.has(normalize(topic)))) &&
    (!filter.collection.size || ancestors(folders, record.folder).some((folder) => filter.collection.has(normalize(folder.name))));
}

export function suggestions(query, { filters, folders, books }) {
  const at = query.lastIndexOf(',') + 1;
  const prefix = query.slice(0, at) + (at ? ' ' : '');
  const typed = normalize(query.slice(at));
  const topics = new Set(Object.values(books).flatMap((book) => book.topics ?? []));
  return [...Object.keys(filters).map((key) => '@' + key),
    ...folders.map((folder) => 'collection: ' + folder.name),
    ...[...topics].map((topic) => 'topic: ' + topic)]
    .filter((value) => normalize(value).replace(': ', ':').startsWith(typed.replace(': ', ':')))
    .map((value) => prefix + value);
}
