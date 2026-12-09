// Debugging settings for a development copy of ReadKnit. They let a read
// skip parts of what a site asks of automated clients, to see what the read
// does without them: the site's robots.txt, and the wait it requests when
// it refuses. A copy from the Chrome Web Store always respects both and has
// no such setting. An unpacked copy respects both until Settings →
// Debugging says otherwise.

/** Whether this copy was loaded unpacked. The store adds an update URL to
 * the manifest of the copies it distributes. The manifest file is fetched,
 * because the engine's document has no `chrome.runtime.getManifest`. */
export const DEBUG_BUILD = !('update_url' in await (await fetch('/manifest.json')).json());

/** The storage key of the setting. Every page of the extension reads it,
 * including the engine's. */
const KEPT = 'debugCourtesy';
const ALL = { robots: true, refusals: true };

/** Returns what a read respects (the engine's `Courtesy`). */
export function courtesy() {
  if (!DEBUG_BUILD) {
    return ALL;
  }
  try {
    return { ...ALL, ...JSON.parse(localStorage.getItem(KEPT) ?? '{}') };
  } catch {
    return ALL;
  }
}

export function setCourtesy(kept) {
  localStorage.setItem(KEPT, JSON.stringify(kept));
}
