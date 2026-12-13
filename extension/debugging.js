// Debugging switches for unpacked development builds. Lets contributors
// disable robots.txt checks or Retry-After/refusal throttling for testing.
// Chrome Web Store builds always enforce both safeguards and never expose
// these switches; unpacked builds also enforce both unless disabled in
// Settings → Debugging.

/** True when loaded unpacked. Chrome Web Store packages always include an
 * `update_url` field in `manifest.json`. Fetched over HTTP because offscreen
 * documents do not have access to `chrome.runtime.getManifest`. */
export const DEBUG_BUILD = !('update_url' in await (await fetch('/manifest.json')).json());

/** `localStorage` key shared across all extension pages, including the
 * offscreen engine document. */
const KEPT = 'debugCourtesy';
const ALL = { robots: true, refusals: true };

/** Returns the active crawler-courtesy settings (matching engine `Courtesy`). */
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
