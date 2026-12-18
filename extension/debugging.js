// Offscreen documents may lack getManifest. Keep safeguards enabled until verified.
export let DEBUG_BUILD = false;
if (chrome.runtime.getManifest) {
  DEBUG_BUILD = !('update_url' in chrome.runtime.getManifest());
} else {
  fetch('/manifest.json').then((response) => response.json()).then((manifest) => {
    DEBUG_BUILD = !('update_url' in manifest);
  }).catch(() => {});
}


const KEPT = 'debugCourtesy';
const ALL = { robots: true, refusals: true };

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
