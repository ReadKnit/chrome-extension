import { pageOf } from './books.js';

const files = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('media', { create: true });

// Older books may still have recordings in local storage.
export async function removeMedia(entries) {
  if (!entries?.length) return;
  const directory = await files();
  await Promise.all(entries.map(({ file }) => directory.removeEntry(file).catch((error) => {
    if (error.name !== 'NotFoundError') throw error;
  })));
}

export async function attachMedia(chapter, entries) {
  for (const { page, file, type } of entries ?? []) {
    if (page !== pageOf(chapter.source)) continue;
    try {
      const handle = await (await files()).getFileHandle(file);
      const blob = await handle.getFile();
      const url = URL.createObjectURL(blob.slice(0, blob.size, type));
      chapter.imageUrls.push(url);
      (chapter.media ??= []).push({ url, video: type.startsWith('video/') });
    } catch {
      chapter.missingMedia = true;
    }
  }
  return chapter;
}
