// The groups in which Export lists the formats, and the stored selection of
// formats (`library.html`).
//
// Export opens the grouped selection in a dialog (`Select All`, `Reading`,
// `Embedding / LLM-Friendly`, `PKB`, `Supported Cloud Docs`, and
// `Plugins`; export-form.js). Each format is in the group that its plugin's
// manifest names (plugin-manifest.js). The dialog shows the formats last
// exported, which are stored here, to export again or change.

const EXPORT_CONFIG_KEY = 'exportConfig';

/** The groups in which Export lists the formats. Each has the folder that
 * contains its formats when several are exported as one zip. A plugin names
 * its format's group in its manifest. A plugin that names none is listed in
 * the last group. */
export const EXPORT_GROUPS = [
  { id: 'reading', title: 'Reading', folder: 'reading' },
  { id: 'embedding', title: 'Embedding / LLM-Friendly', folder: 'embedding' },
  { id: 'pkb', title: 'PKB', folder: 'pkb' },
  { id: 'cloud_docs', title: 'Supported Cloud Docs', folder: 'cloud-docs' },
  { id: 'plugins', title: 'Plugins', folder: 'plugins' },
];

/** The id of the group for a plugin whose manifest names none. */
export const OTHER_GROUP = 'plugins';

/** The pattern of a plugin's format id, as its metadata may name it. */
const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

const DEFAULT_EXPORT_CONFIG = {
  configured: false,
  formats: ['epub'],
};

/** Returns the folder that contains the formats of `group` when several are
 * exported as one zip. */
export function exportFolder(group) {
  return EXPORT_GROUPS.find((each) => each.id === group).folder;
}

/** Validates and canonicalizes the selection of formats. When `plugins`
 * (the ids of the enabled plugins) is given, the result keeps the selected
 * formats that are in it, in its order. When `plugins` is null, the result
 * keeps every selected id that a plugin may use, in the order selected. */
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

/** Reads the stored selection of formats from `localStorage`. */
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

/** Saves the selection of formats to `localStorage`. */
export function writeLocalExportConfig(patch) {
  const next = normalizeExportConfig(patch, readLocalExportConfig());
  localStorage.setItem(EXPORT_CONFIG_KEY, JSON.stringify(next));
  return next;
}

/** Returns a concise, human-readable summary of the formats of `catalog`
 * that `config` selects, for tooltips. `catalog` is the list of formats
 * Export shows (plugins.js `catalogOf`). */
export function describeExportSelection(config, catalog) {
  const formats = config?.formats ?? ['epub'];
  const chosen = catalog.filter((f) => formats.includes(f.id));
  if (chosen.length > 1) {
    return chosen.length === catalog.length ? `All ${catalog.length} formats (.zip)` : `${chosen.length} formats (.zip)`;
  }
  const [item] = chosen;
  return item ? item.label : formats[0] ?? 'EPUB';
}

/** Returns the label of the Export dialog's button, which exports the
 * selected formats of `catalog`. For a single format, the label is the one
 * its plugin's manifest specifies (`action`). */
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
