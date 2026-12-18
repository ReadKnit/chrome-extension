import manifest from './manifest.json' with { type: 'json' };

export const VERSION = /^\d+\.\d+\.\d+$/;

export function later(one, other) {
  const [a, b] = [one, other].map((version) => version.split('.').map(Number));
  const at = a.findIndex((number, place) => number !== b[place]);
  return at !== -1 && a[at] > b[at];
}

export function requiresNewerExtension(minimum, current) {
  if (minimum === undefined) return false;
  if (typeof minimum !== 'string' || !VERSION.test(minimum)) {
    throw new Error('Invalid min-extension-version. Expected major.minor.patch');
  }
  return later(minimum, current ?? manifest.version);
}
