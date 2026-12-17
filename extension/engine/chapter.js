import documents from '../reader-assets/document.js';
import html from '../reader-assets/html.js';

const { MIME_TYPES, published } = documents;
const { Html } = html;

// Render in the database worker so image bytes never have to cross a message
// boundary. The receiving preview owns the URLs until it is replaced.
export function renderChapter(library, id, order) {
  const chapter = library.section(id, order);
  const images = new Map();
  const content = new Html({
    href: (href) => href,
    imageSrc(source) {
      if (source.type !== 'asset') return null;
      const { path } = source;
      if (!images.has(path)) {
        const asset = library.asset(id, path);
        images.set(path, asset && URL.createObjectURL(new Blob([asset.data], { type: MIME_TYPES[asset.mime_type] })));
      }
      return images.get(path);
    },
  });
  try {
    return {
      title: chapter.title.trim() || `Section ${order}`,
      author: chapter.attribution.author,
      source: chapter.attribution.source,
      published: published(chapter),
      body: content.blocks(chapter.blocks),
      imageUrls: [...images.values()].filter(Boolean),
    };
  } catch (error) {
    for (const url of images.values()) if (url) URL.revokeObjectURL(url);
    throw error;
  }
}
