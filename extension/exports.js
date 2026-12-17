const EXPORT_CONFIG_KEY = 'exportConfig';

export const EXPORT_GROUPS = [
  { id: 'reading', title: 'Reading', folder: 'reading' },
  { id: 'embedding', title: 'Embedding / LLM-Friendly', folder: 'embedding' },
  { id: 'pkb', title: 'PKB', folder: 'pkb' },
  { id: 'cloud_docs', title: 'Supported Cloud Docs', folder: 'cloud-docs' },
  { id: 'plugins', title: 'Plugins', folder: 'plugins' },
];

export const OTHER_GROUP = 'plugins';

const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

const DEFAULT_EXPORT_CONFIG = {
  configured: false,
  formats: ['epub'],
};

export function exportFolder(group) {
  return EXPORT_GROUPS.find((each) => each.id === group).folder;
}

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

export function readLocalExportConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_CONFIG_KEY) ?? 'null');
    if (raw) {
      return normalizeExportConfig(raw);
    }
  } catch {
  }
  return { ...DEFAULT_EXPORT_CONFIG };
}

export function writeLocalExportConfig(patch) {
  const next = normalizeExportConfig(patch, readLocalExportConfig());
  localStorage.setItem(EXPORT_CONFIG_KEY, JSON.stringify(next));
  return next;
}

export function describeExportSelection(config, catalog) {
  const formats = config?.formats ?? ['epub'];
  const chosen = catalog.filter((f) => formats.includes(f.id));
  if (chosen.length > 1) {
    return chosen.length === catalog.length ? `All ${catalog.length} formats (.zip)` : `${chosen.length} formats (.zip)`;
  }
  const [item] = chosen;
  return item ? item.label : formats[0] ?? 'EPUB';
}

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
