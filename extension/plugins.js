// Manages built-in and user-added export plugins, their enabled state, option
// values, and approved asset downloads.
//
// Built-in formats come from `plugin-repository.js` (bundled or updated) and
// remain enabled unless disabled in `pluginsOff`. User-added plugins live in
// `chrome.storage.local` with their source, engine metadata, Chrome manifest,
// approved asset URLs, and enabled flag; an enabled custom plugin with the
// same ID overrides the corresponding built-in format.
//
// Approved assets are downloaded without cookies, validated by type, cached in
// OPFS, and passed to sandboxed plugins strictly as data.

import { engine } from './messages.js';
import { OTHER_GROUP } from './exports.js';
import { checkManifest } from './plugin-manifest.js';
import { providedPlugins } from './plugin-repository.js';

/** Stored user-added plugins: `[{ metadata, manifest, source, enabled, addresses }]`. */
const PLUGINS = 'plugins';

/** Built-in plugin IDs disabled by the user. */
const SHIPPED_OFF = 'pluginsOff';

/** Saved per-plugin option values keyed by plugin ID (`{ [id]: { [name]: value } }`). */
const OPTIONS = 'pluginOptions';

/** OPFS root directory for cached plugin assets (`plugin-assets/<pluginId>/<assetId>`). */
export const ASSETS = 'plugin-assets';

/** Cached metadata/manifests parsed from the latest built-in plugin bundle. */
let shipped = null;

/** Reads and validates the built-in plugins in index order, caching per bundle revision. */
async function shippedPlugins() {
  const provided = await providedPlugins();
  if (shipped?.provided !== provided) {
    const plugins = Promise.all(provided.plugins.map(async ({ source }) => (
      { ...await engine('readPlugin', { source }), source, shipped: true }
    ))).catch((error) => {
      if (shipped?.plugins === plugins) {
        shipped = null;
      }
      throw error;
    });
    shipped = { provided, plugins };
  }
  return shipped.plugins;
}

async function addedPlugins() {
  const { [PLUGINS]: plugins = [] } = await chrome.storage.local.get(PLUGINS);
  return plugins;
}

async function shippedOff() {
  const { [SHIPPED_OFF]: off = [] } = await chrome.storage.local.get(SHIPPED_OFF);
  return off;
}

async function optionsSet() {
  const { [OPTIONS]: options = {} } = await chrome.storage.local.get(OPTIONS);
  return options;
}

/** Returns all plugins (built-in first, excluding any overridden by an enabled
 * custom plugin, followed by user-added plugins) annotated with Export `group`,
 * sort `place`, and stored `options`. */
export async function readPlugins() {
  const [added, shipped, off, options] = await Promise.all([addedPlugins(), shippedPlugins(), shippedOff(), optionsSet()]);
  const replaced = new Set(added.filter((plugin) => plugin.enabled).map((plugin) => plugin.metadata.id));
  const listed = (plugin) => {
    const { id } = plugin.metadata;
    const manifest = plugin.manifest ?? checkManifest();
    const format = shipped.findIndex(({ metadata }) => metadata.id === id);
    return {
      ...plugin,
      manifest,
      group: manifest.group ?? shipped[format]?.manifest.group ?? OTHER_GROUP,
      place: format === -1 ? shipped.length : format,
      options: options[id] ?? {},
    };
  };
  return [
    ...shipped
      .filter(({ metadata }) => !replaced.has(metadata.id))
      .map((plugin) => listed({ ...plugin, enabled: !off.includes(plugin.metadata.id) })),
    ...added.map(listed),
  ];
}

/** Returns enabled plugins ordered by their Export slot position. */
export async function enabledPlugins() {
  return (await readPlugins()).filter((plugin) => plugin.enabled).sort((one, other) => one.place - other.place);
}

/** Returns the active `epub` plugin for chapter previews, falling back to the
 * built-in `epub` plugin even when disabled for Export. */
export async function previewPlugin() {
  const writesEpub = ({ metadata }) => metadata.id === 'epub';
  return (await enabledPlugins()).find(writesEpub) ?? (await readPlugins()).find((plugin) => plugin.shipped && writesEpub(plugin));
}

/** Persists user option values for plugin `id`. */
export async function setPluginOptions(id, options) {
  await chrome.storage.local.set({ [OPTIONS]: { ...await optionsSet(), [id]: options } });
}

/** Clears saved option values for all plugins, restoring manifest defaults. */
export async function resetPluginOptions() {
  await chrome.storage.local.remove(OPTIONS);
}

/** Returns true for `https://` URLs or local loopback `http://` URLs used in
 * development (matching the engine's asset URL policy). */
export function isSecure(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

/** Validates plugin script `source` in the engine/sandbox and returns its
 * `{ metadata, manifest, dependencies }` for user review before installing. */
export async function readPlugin(source) {
  const { metadata, manifest } = await engine('readPlugin', { source });
  const dependencies = (metadata.approved_deps ?? []).map(({ id, dependency: { asset_download: download } }) => ({
    id,
    type: download.asset_type,
    source: download.source,
  }));
  return { metadata, manifest, dependencies };
}

/** Fetches `address` without cookies and returns deduplicated secure link URLs
 * for `options_from_website` plugin dependencies. */
export async function optionsFrom(address) {
  const response = await fetch(address, { credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`${address} returned HTTP ${response.status}`);
  }
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const links = [...page.querySelectorAll('a[href]')].map((link) => {
    try {
      return new URL(link.getAttribute('href'), address).href;
    } catch {
      return null;
    }
  });
  return [...new Set(links.filter((link) => link !== null && isSecure(link)))];
}

/** Returns (creating if needed) the OPFS asset directory for plugin `id`. */
async function assetFolder(id) {
  const root = await navigator.storage.getDirectory();
  const assets = await root.getDirectoryHandle(ASSETS, { create: true });
  return assets.getDirectoryHandle(id, { create: true });
}

/** Downloads an approved asset without cookies and validates its payload
 * (`json` parses as UTF-8 JSON, `text` decodes as UTF-8, `media` accepts raw bytes). */
async function download(type, address) {
  if (!isSecure(address)) {
    throw new Error(`${address} must be an https:// URL`);
  }
  const response = await fetch(address, { credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`${address} returned HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    if (type === 'json') {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } else if (type === 'text') {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  } catch {
    throw new Error(`${address} is not valid ${type === 'json' ? 'JSON' : 'UTF-8 text'}`);
  }
  return bytes;
}

/** Loads cached approved assets for `plugin` (`{ [assetId]: Uint8Array }`),
 * downloading and caching any missing files from `addresses`. */
export async function assetsOf({ metadata, addresses = {} }) {
  const assets = {};
  // Skip creating an OPFS directory when a plugin declares no assets.
  if (!metadata.approved_deps?.length) {
    return assets;
  }
  const folder = await assetFolder(metadata.id);
  for (const { id, dependency: { asset_download: { asset_type: type } } } of metadata.approved_deps) {
    try {
      assets[id] = new Uint8Array(await (await (await folder.getFileHandle(id)).getFile()).arrayBuffer());
    } catch {
      try {
        assets[id] = await download(type, addresses[id]);
      } catch (error) {
        throw new Error(`Couldn't download asset "${id}" for ${metadata.name}: ${error.message}`);
      }
      const writable = await (await folder.getFileHandle(id, { create: true })).createWritable();
      await writable.write(assets[id]);
      await writable.close();
    }
  }
  return assets;
}

async function forgetAssets(id) {
  const root = await navigator.storage.getDirectory();
  const assets = await root.getDirectoryHandle(ASSETS, { create: true });
  await assets.removeEntry(id, { recursive: true }).catch(() => {});
}

/** Installs (or replaces) a user-added plugin after downloading and caching its
 * approved assets. Returns the replaced plugin's metadata, or null if new. */
export async function addPlugin(source, metadata, manifest, addresses) {
  const plugins = await addedPlugins();
  const at = plugins.findIndex((plugin) => plugin.metadata.id === metadata.id);
  const replaced = at === -1 ? null : plugins[at].metadata;
  await forgetAssets(metadata.id);
  const plugin = { metadata, manifest, source, enabled: true, addresses };
  await assetsOf(plugin);
  plugins.splice(at === -1 ? plugins.length : at, at === -1 ? 0 : 1, plugin);
  await chrome.storage.local.set({ [PLUGINS]: plugins });
  return replaced;
}

/** Enables or disables a built-in (via `pluginsOff`) or user-added plugin. */
export async function setPluginEnabled({ metadata: { id }, shipped = false }, enabled) {
  if (shipped) {
    const off = (await shippedOff()).filter((each) => each !== id);
    await chrome.storage.local.set({ [SHIPPED_OFF]: enabled ? off : [...off, id] });
    return;
  }
  const plugins = await addedPlugins();
  await chrome.storage.local.set({
    [PLUGINS]: plugins.map((plugin) => (plugin.metadata.id === id ? { ...plugin, enabled } : plugin)),
  });
}

/** Removes a user-added plugin and its cached assets. Also clears stored option
 * values unless a built-in plugin shares the same ID. */
export async function removePlugin(id) {
  const [plugins, shipped, { [id]: removed, ...options }] = await Promise.all([addedPlugins(), shippedPlugins(), optionsSet()]);
  await chrome.storage.local.set({
    [PLUGINS]: plugins.filter((plugin) => plugin.metadata.id !== id),
    ...(!shipped.some(({ metadata }) => metadata.id === id) && { [OPTIONS]: options }),
  });
  await forgetAssets(id);
}

/** Maps enabled plugins into Export dialog catalog entries. */
export function catalogOf(plugins) {
  return plugins.map(({ metadata, manifest, group, options }) => ({
    id: metadata.id,
    label: metadata.name,
    description: metadata.description,
    icon: metadata.icon ?? null,
    action: manifest.action,
    group,
    manifest,
    options,
  }));
}
