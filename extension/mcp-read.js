export function readBook(library, { method, id, section, query, limit }) {
  switch (method) {
    case 'list_documents':
      return library.documents();
    case 'get_document': {
      const summary = library.documents().find((book) => book.id === id);
      if (!summary) throw new Error('Book not found');
      return { ...summary, sections: library.outline(id).sections };
    }
    case 'search':
      return library.search(query, limit ?? 20);
    case 'read_section':
      return library.section(id, section);
    default:
      throw new Error('Unsupported MCP request');
  }
}
