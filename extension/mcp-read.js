export function readBook(library, { method, id, section, query, limit }, allowed = null) {
  const ids = allowed === null ? null : new Set(allowed);
  const visible = (id) => !ids || ids.has(id);
  switch (method) {
    case 'list_documents':
      return library.documents().filter((book) => visible(book.id));
    case 'get_document': {
      const summary = library.documents().find((book) => book.id === id && visible(id));
      if (!summary) throw new Error('Book not found');
      return { ...summary, sections: library.outline(id).sections };
    }
    case 'search': {
      const wanted = limit ?? 20;
      if (!Number.isSafeInteger(wanted) || wanted < 0) throw new Error('Invalid search limit');
      if (!ids) return library.search(query, wanted);
      if (!ids.size || !wanted) return [];
      // The engine ranks the whole library. Apply the limit after filtering.
      for (let size = wanted; ; size *= 2) {
        const hits = library.search(query, size);
        const matches = hits.filter((hit) => visible(hit.document_id));
        if (matches.length >= wanted || hits.length < size) return matches.slice(0, wanted);
      }
    }
    case 'read_section':
      if (!visible(id)) throw new Error('Book not found');
      return library.section(id, section);
    default:
      throw new Error('Unsupported MCP request');
  }
}
