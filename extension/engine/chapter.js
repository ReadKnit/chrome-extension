import documents from '../reader-assets/document.js';
import html from '../reader-assets/html.js';

const { MIME_TYPES, published } = documents;
const { Html } = html;

// Render in the database worker so image bytes never have to cross a message
// boundary. The receiving preview owns the URLs until it is replaced.
export function renderChapter(library, id, order) {
  const chapter = library.section(id, order);
  const images = new Map();
  let hasPendingImages = false;
  const content = new Html({
    href: (href) => href,
    imageSrc(source) {
      if (source.type !== 'asset') {
        hasPendingImages = true;
        return null;
      }
      const { path } = source;
      if (!images.has(path)) {
        const asset = library.asset(id, path);
        images.set(path, asset && URL.createObjectURL(new Blob([asset.data], { type: MIME_TYPES[asset.mime_type] })));
      }
      const url = images.get(path);
      if (!url) hasPendingImages = true;
      return url;
    },
  });
  try {
    return {
      title: chapter.title.trim() || `Section ${order}`,
      author: chapter.attribution.author,
      source: chapter.attribution.source,
      published: published(chapter),
      headings: chapterHeadings(chapter.blocks),
      body: content.blocks(chapter.blocks),
      imageUrls: [...images.values()].filter(Boolean),
      hasPendingImages,
    };
  } catch (error) {
    for (const url of images.values()) if (url) URL.revokeObjectURL(url);
    throw error;
  }
}

// Follow the renderer’s document order. Ordinals also identify headings with
// no anchor or with the same title as another heading.
export function chapterHeadings(blocks) {
  const headings = [];
  function visit(items) {
    for (const block of items) {
      if (block.type === 'heading') {
        headings.push({ level: block.level, title: documents.plainText([block]).trim() });
      } else if (block.type === 'list') {
        block.items.forEach(visit);
      } else if (block.type === 'quote') {
        visit(block.blocks);
      } else if (block.type === 'definitions') {
        for (const entry of block.entries) if (entry.blocks) visit(entry.blocks);
      }
    }
  }
  visit(blocks);
  return headings;
}
