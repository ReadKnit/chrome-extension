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

export function exportFolder(group) {
  return EXPORT_GROUPS.find((each) => each.id === group).folder;
}

export function readFormats() {
  try {
    const { formats } = JSON.parse(localStorage.getItem(EXPORT_CONFIG_KEY));
    const valid = formats.map((id) => String(id).trim().toLowerCase()).filter((id) => PLUGIN_ID.test(id));
    if (valid.length) return valid;
  } catch {}
  return ['epub'];
}

export function saveFormats(formats) {
  localStorage.setItem(EXPORT_CONFIG_KEY, JSON.stringify({ formats }));
}

export function describeExportSelection(formats, catalog) {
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
