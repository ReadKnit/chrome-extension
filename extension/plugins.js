import { engine } from './messages.js';
import { OTHER_GROUP } from './exports.js';
import { checkManifest } from './plugin-manifest.js';
import { providedPlugins } from './plugin-repository.js';

const PLUGINS = 'plugins';

const SHIPPED_OFF = 'pluginsOff';

const OPTIONS = 'pluginOptions';

export const ASSETS = 'plugin-assets';

let shipped = null;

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

export async function enabledPlugins() {
  return (await readPlugins()).filter((plugin) => plugin.enabled).sort((one, other) => one.place - other.place);
}

export async function previewPlugin() {
  const writesEpub = ({ metadata }) => metadata.id === 'epub';
  return (await enabledPlugins()).find(writesEpub) ?? (await readPlugins()).find((plugin) => plugin.shipped && writesEpub(plugin));
}

export async function setPluginOptions(id, options) {
  await chrome.storage.local.set({ [OPTIONS]: { ...await optionsSet(), [id]: options } });
}

export async function resetPluginOptions() {
  await chrome.storage.local.remove(OPTIONS);
}

export function isSecure(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

export async function readPlugin(source) {
  const { metadata, manifest } = await engine('readPlugin', { source });
  const dependencies = (metadata.approved_deps ?? []).map(({ id, dependency: { asset_download: download } }) => ({
    id,
    type: download.asset_type,
    source: download.source,
  }));
  return { metadata, manifest, dependencies };
}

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

async function assetFolder(id) {
  const root = await navigator.storage.getDirectory();
  const assets = await root.getDirectoryHandle(ASSETS, { create: true });
  return assets.getDirectoryHandle(id, { create: true });
}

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

export async function assetsOf({ metadata, addresses = {} }) {
  const assets = {};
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

export async function removePlugin(id) {
  const [plugins, shipped, { [id]: removed, ...options }] = await Promise.all([addedPlugins(), shippedPlugins(), optionsSet()]);
  await chrome.storage.local.set({
    [PLUGINS]: plugins.filter((plugin) => plugin.metadata.id !== id),
    ...(!shipped.some(({ metadata }) => metadata.id === id) && { [OPTIONS]: options }),
  });
  await forgetAssets(id);
}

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
