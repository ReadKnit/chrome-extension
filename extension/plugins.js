// The extension's plugins. A plugin is a renderer: a script that the engine
// runs in its sandbox (sandbox.js). It can access only the book it receives,
// what the extension provides to its plugins, and the assets the user
// approved for it.
//
// ReadKnit's formats are plugins that ReadKnit provides
// (plugin-repository.js). Each is one script, named after its format's id,
// either as shipped with the extension or as last installed from the
// plugin repository. Each writes its format until the user disables it.
//
// The plugins the user added are stored in the extension's storage. Each is
// stored with:
// - its metadata (its name, description, icon and version, for Settings to
//   show);
// - its manifest for this extension (plugin-manifest.js: its group in
//   Export, and the options it declares);
// - the URL of each asset it depends on, as the user approved it;
// - whether it is enabled.
// An added plugin with the id of a provided plugin replaces it while the
// added plugin is enabled.
//
// The assets are downloaded once the user approves them, stored in the
// extension's origin private file system, and passed to the plugin as data.
// They are never executed. The values the user sets for a plugin's options
// are stored for it, under its id.

import { engine } from './messages.js';
import { OTHER_GROUP } from './exports.js';
import { checkManifest } from './plugin-manifest.js';
import { providedPlugins } from './plugin-repository.js';

/** `[{ metadata, manifest, source, enabled, addresses }]`: the plugins the
 * user added, in the order they were added. `addresses` maps each asset's
 * approval id to its URL */
const PLUGINS = 'plugins';

/** The ids of the plugins ReadKnit provides that the user disabled */
const SHIPPED_OFF = 'pluginsOff';

/** `{[plugin id]: {[name]: value}}`: the values the user set for each
 * plugin's options, which its manifest declares */
const OPTIONS = 'pluginOptions';

/** The folder where the assets are stored: a folder per plugin, a file per
 * asset. */
export const ASSETS = 'plugin-assets';

/** The provided plugins last read, and the provided set they were read from */
let shipped = null;

/** Returns the plugins ReadKnit provides, `[{ metadata, manifest, source,
 * shipped: true }]`, one for each of its formats, in the order their index
 * lists them. They are read once per provided set. They are read again
 * when the set changes, or when the previous read failed. */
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

/** Returns the plugins. The plugins ReadKnit provides come first. Each is
 * enabled until the user disables it, and is listed unless an added plugin
 * with the same id is enabled. The plugins the user added follow. Each
 * plugin has:
 * - `group`: the group in which Export lists it. This is the group its
 *   manifest names, otherwise the group of the provided plugin whose format
 *   it writes, otherwise the last group.
 * - `place`: its position in Export. The provided formats come first, in
 *   their order, then the others.
 * - `options`: the values the user set for its options. */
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

/** Returns the enabled plugins as Export lists them, each format in its
 * position. */
export async function enabledPlugins() {
  return (await readPlugins()).filter((plugin) => plugin.enabled).sort((one, other) => one.place - other.place);
}

/** Returns the plugin that lays out the preview: the enabled plugin that
 * writes EPUB, otherwise the one ReadKnit provides. The provided plugin
 * lays the book out for reading even when it is disabled for Export. */
export async function previewPlugin() {
  const writesEpub = ({ metadata }) => metadata.id === 'epub';
  return (await enabledPlugins()).find(writesEpub) ?? (await readPlugins()).find((plugin) => plugin.shipped && writesEpub(plugin));
}

/** Stores `options` as the values the user set for the options of the plugin `id`. */
export async function setPluginOptions(id, options) {
  await chrome.storage.local.set({ [OPTIONS]: { ...await optionsSet(), [id]: options } });
}

/** Discards the values the user set for every plugin's options. Each option
 * is back to the default its plugin declares. */
export async function resetPluginOptions() {
  await chrome.storage.local.remove(OPTIONS);
}

/** Returns whether `address` is an https URL, or an http URL of this
 * computer, where a plugin is tried during development. This matches the
 * engine's contract. */
export function isSecure(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

/** Reads the plugin with script `source`, for the user to approve. Returns
 * its metadata (once the engine accepts it), its manifest for this
 * extension, and its dependencies. Each dependency is `{id, type, source}`,
 * with `source` as the metadata specifies it (`{url}`,
 * `{user_selected_url}` or `{options_from_website}`). Throws the reason the
 * engine rejects the plugin. */
export async function readPlugin(source) {
  const { metadata, manifest } = await engine('readPlugin', { source });
  const dependencies = (metadata.approved_deps ?? []).map(({ id, dependency: { asset_download: download } }) => ({
    id,
    type: download.asset_type,
    source: download.source,
  }));
  return { metadata, manifest, dependencies };
}

/** Returns the URLs that the page at `address` links to, without
 * duplicates, for the user to pick one from. Only URLs that a plugin may
 * download are returned. */
export async function optionsFrom(address) {
  const response = await fetch(address, { credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`${address} answered ${response.status}`);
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

/** Returns the folder of the assets of the plugin `id`. */
async function assetFolder(id) {
  const root = await navigator.storage.getDirectory();
  const assets = await root.getDirectoryHandle(ASSETS, { create: true });
  return assets.getDirectoryHandle(id, { create: true });
}

/** Downloads the asset of `type` at `address` and returns it, once it is
 * valid for its type: JSON that parses, text that is UTF-8, or any media. */
async function download(type, address) {
  if (!isSecure(address)) {
    throw new Error(`${address} is no https address`);
  }
  const response = await fetch(address, { credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`${address} answered ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    if (type === 'json') {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } else if (type === 'text') {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  } catch {
    throw new Error(`${address} is no ${type === 'json' ? 'JSON' : 'text'}`);
  }
  return bytes;
}

/** Returns the assets of `plugin`, `{[approval id]: Uint8Array}`. Each is
 * read from storage, or downloaded from the URL the user approved and then
 * stored. Throws the reason an asset could not be downloaded. */
export async function assetsOf({ metadata, addresses = {} }) {
  const assets = {};
  // A plugin with no dependencies has no folder.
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
        throw new Error(`Couldn't download ${metadata.name}'s ${id}: ${error.message}`);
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

/** Adds the plugin with script `source`, metadata `metadata` and manifest
 * `manifest` (from `readPlugin`), enabled, once its assets are downloaded.
 * `addresses` maps each approval id to the URL the user approved for it. A
 * plugin with the same id is replaced, together with its assets. Returns
 * the metadata of the plugin it replaced, if any. Throws the reason the
 * plugin could not be added. */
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

/** Enables or disables `plugin`, one of those `readPlugins` lists. A plugin
 * the extension ships is recorded by its id. A plugin the user added is
 * updated where it is stored. */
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

/** Removes the plugin the user added, together with its approved assets and
 * the values the user set for its options. The option values are kept when
 * ReadKnit provides the same format, because they also apply to the
 * provided plugin. */
export async function removePlugin(id) {
  const [plugins, shipped, { [id]: removed, ...options }] = await Promise.all([addedPlugins(), shippedPlugins(), optionsSet()]);
  await chrome.storage.local.set({
    [PLUGINS]: plugins.filter((plugin) => plugin.metadata.id !== id),
    ...(!shipped.some(({ metadata }) => metadata.id === id) && { [OPTIONS]: options }),
  });
  await forgetAssets(id);
}

/** Returns the formats Export lists: those that `plugins` write (the
 * enabled plugins, from `enabledPlugins`). Each has the properties its
 * plugin specifies, its group, the options its manifest declares, and the
 * values the user set for them. */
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
