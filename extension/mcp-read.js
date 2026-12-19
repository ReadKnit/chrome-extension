function summary({ id, title, author, section_count }) {
  const book = { id, title, section_count };
  if (author) book.author = author;
  return book;
}

export function readBook(library, { method, id, section, query, limit }, allowed = null) {
  const ids = allowed === null ? null : new Set(allowed);
  const visible = (id) => !ids || ids.has(id);
  switch (method) {
    case 'list_documents':
      return library.documents().filter((book) => visible(book.id)).map(summary);
    case 'get_document': {
      const book = library.documents().find((book) => book.id === id && visible(id));
      if (!book) throw new Error('Book not found');
      const detail = summary(book);
      for (const key of ['publisher', 'description', 'lang_code', 'missing', 'reserved']) {
        if (book[key]?.length) detail[key] = book[key];
      }
      return { ...detail, sections: library.outline(id).sections };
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
