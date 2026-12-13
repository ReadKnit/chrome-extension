// Export format groups and persisted format selection (`library.html`).
//
// The Export dialog displays grouped formats (`Select All`, `Reading`,
// `Embedding / LLM-Friendly`, `PKB`, `Supported Cloud Docs`, and `Plugins`;
// see `export-form.js`). Each format appears in the group declared by its
// plugin manifest (`plugin-manifest.js`), pre-populated with the last saved
// selection.

const EXPORT_CONFIG_KEY = 'exportConfig';

/** Export dialog groups and their archive subfolders when multiple formats
 * are bundled into one `.zip`. Plugins without a declared group appear in
 * the final `Plugins` group. */
export const EXPORT_GROUPS = [
  { id: 'reading', title: 'Reading', folder: 'reading' },
  { id: 'embedding', title: 'Embedding / LLM-Friendly', folder: 'embedding' },
  { id: 'pkb', title: 'PKB', folder: 'pkb' },
  { id: 'cloud_docs', title: 'Supported Cloud Docs', folder: 'cloud-docs' },
  { id: 'plugins', title: 'Plugins', folder: 'plugins' },
];

/** Fallback group ID for plugins that omit a `chrome.group` field. */
export const OTHER_GROUP = 'plugins';

/** Valid format/plugin ID pattern declared in plugin metadata. */
const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

const DEFAULT_EXPORT_CONFIG = {
  configured: false,
  formats: ['epub'],
};

/** Returns the `.zip` subfolder name for `group`. */
export function exportFolder(group) {
  return EXPORT_GROUPS.find((each) => each.id === group).folder;
}

/** Validates and normalizes an export format selection. If `plugins` (enabled
 * plugin IDs) is provided, filters and orders the selection to match `plugins`;
 * otherwise keeps all syntactically valid plugin IDs in their given order. */
export function normalizeExportConfig(patch = {}, base = DEFAULT_EXPORT_CONFIG, plugins = null) {
  const merged = { ...DEFAULT_EXPORT_CONFIG, ...base, ...patch };
  const rawFormats = Array.isArray(merged.formats) ? merged.formats : [];
  const requested = new Set(rawFormats.map((id) => String(id).trim().toLowerCase()));
  const formats = plugins ? plugins.filter((id) => requested.has(id)) : [...requested].filter((id) => PLUGIN_ID.test(id));
  if (formats.length === 0) {
    throw new Error('Select at least one export format.');
  }
  return {
    configured: Boolean(merged.configured),
    formats,
  };
}

/** Loads the saved export format selection from `localStorage`. */
export function readLocalExportConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_CONFIG_KEY) ?? 'null');
    if (raw) {
      return normalizeExportConfig(raw);
    }
  } catch {
    // Fall through to the default.
  }
  return { ...DEFAULT_EXPORT_CONFIG };
}

/** Persists the export format selection to `localStorage`. */
export function writeLocalExportConfig(patch) {
  const next = normalizeExportConfig(patch, readLocalExportConfig());
  localStorage.setItem(EXPORT_CONFIG_KEY, JSON.stringify(next));
  return next;
}

/** Returns a short status-line summary of the selected formats in `catalog`
 * (built by `catalogOf` in `plugins.js`). */
export function describeExportSelection(config, catalog) {
  const formats = config?.formats ?? ['epub'];
  const chosen = catalog.filter((f) => formats.includes(f.id));
  if (chosen.length > 1) {
    return chosen.length === catalog.length ? `All ${catalog.length} formats (.zip)` : `${chosen.length} formats (.zip)`;
  }
  const [item] = chosen;
  return item ? item.label : formats[0] ?? 'EPUB';
}

/** Returns the Export dialog's primary button label, using a plugin's custom
 * `action` label when exporting a single format. */
export function primaryExportButtonLabel({
  formats,
  catalog,
  needsTokenizerDownload = false,
}) {
  if (formats.length === 0) {
    return 'Export';
  }
  if (needsTokenizerDownload) {
    return formats.length > 1 ? 'Download & Export (.zip)' : 'Download & Export';
  }
  if (formats.length > 1) {
    return formats.length === catalog.length ? 'Export All Formats (.zip)' : `Export ${formats.length} Formats (.zip)`;
  }
  const single = catalog.find((f) => f.id === formats[0]);
  return single ? single.action ?? `Export ${single.label}` : 'Export';
}
