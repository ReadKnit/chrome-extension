export const DEBUG_BUILD = !('update_url' in await (await fetch('/manifest.json')).json());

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
