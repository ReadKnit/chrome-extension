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
    case 'read_section': {
      const stack = [...library.document(id).sections].reverse();
      while (stack.length) {
        const current = stack.pop();
        if (--section === 0) return { ...current, sections: [] };
        for (let i = current.sections.length - 1; i >= 0; i--) stack.push(current.sections[i]);
      }
      throw new Error('Section not found');
    }
    default:
      throw new Error('Unsupported MCP request');
  }
}
