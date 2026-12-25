import documents from '../reader-assets/document.js';
import { chaptersIn, sourceJson, sourceOf } from '../books.js';

const { pageKey, sectionsInOrder, visitInlines } = documents;

export function matchingBooks(library, urls) {
  const pages = new Set(urls.map(pageKey));
  const matches = [];
  for (const book of library.documents()) {
    const origin = sourceOf(book);
    if ((origin && pages.has(pageKey(origin.address))) ||
        chaptersIn(library.outline(book.id).sections).some(({ chapter }) => pages.has(pageKey(chapter.source_url)))) {
      matches.push({ id: book.id, title: book.title });
    }
  }
  return matches;
}

// Update pages in place, preserving the saved hierarchy. Only new pages
// follow the incoming hierarchy, with already saved parents skipped.
export function mergePages(saved, incoming, source, origin) {
  const page = (section) => pageKey(section.attribution.source);
  const existing = new Map(sectionsInOrder(saved).map((section) => [page(section), section]));
  const failed = new Set(incoming.missing.filter((m) => m.kind === 'page').map((m) => pageKey(m.address)));
  if (!sectionsInOrder(incoming).some((section) => !failed.has(page(section)))) {
    throw new Error('None of the pages could be read. The saved book was kept.');
  }
  const updated = new Set();
  function additions(sections) {
    return sections.flatMap((section) => {
      const children = additions(section.sections);
      const key = page(section);
      if (!key) return children;
      const previous = existing.get(key);
      if (!previous) return [{ ...section, sections: children }];
      if (!failed.has(key)) {
        Object.assign(previous, section, { sections: previous.sections });
        updated.add(key);
      }
      return children;
    });
  }
  saved.sections.push(...additions(incoming.sections));

  const paths = new Set();
  const remote = new Set();
  const merged = sectionsInOrder(saved);
  for (const section of merged) {
    visitInlines(section.blocks, (inline) => {
      if (inline.type !== 'image') return;
      const { path, url } = inline.source;
      if (path) paths.add(path);
      else remote.add(url);
    });
  }
  const assets = new Map([...saved.assets, ...incoming.assets].map((asset) => [asset.path, asset]));
  saved.assets = [...assets.values()].filter((asset) => paths.has(asset.path));
  const kept = saved.missing.filter((m) => m.kind !== 'page' || !updated.has(pageKey(m.address)));
  const added = incoming.missing.filter((m) => m.kind !== 'page' || !existing.has(pageKey(m.address)));
  const missing = [...kept, ...added].filter((m) => m.kind !== 'image' || remote.has(m.address));
  saved.missing = [...new Map(missing.map((m) => [m.kind + m.address, m])).values()];
  saved.reserved = [...new Map([...saved.reserved, ...incoming.reserved].map((r) => [r.site, r])).values()];

  // Refetch must include the pages kept from the older book too.
  const links = (sections) => sections.flatMap(({ title, attribution, sections }) => {
    const sub_urls = links(sections);
    return attribution.source ? [{ title, url: attribution.source, sub_urls }] : sub_urls;
  });
  const base = origin ?? JSON.parse(source);
  const arranged = links(saved.sections);
  const included = new Set(merged.map(page));
  const excluded = base.excluded?.filter((url) => !included.has(pageKey(url)));
  const placement = base.toc === 'merged' ? { arranged } : { toc: 'links', toc_label: 'Pages given', links: arranged };
  return sourceJson({ ...base, ...placement, excluded });
}
