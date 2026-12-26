import { VERSION, later, requiresNewerExtension } from './plugin-version.js';

const REPOSITORY = {
  head: 'https://api.github.com/repos/ReadKnit/js-plugins/commits/main',
  trees: 'https://api.github.com/repos/ReadKnit/js-plugins/git/trees',
  files: 'https://raw.githubusercontent.com/ReadKnit/js-plugins',
};

export const PLUGINS_REPOSITORY = 'github.com/ReadKnit/js-plugins';

export const UPDATE = 'plugins-update';
const CURRENT = 'current';
const INDEX = 'index.json';

const NAME = /^[a-z][a-z0-9-]*$/;

function indexOf(text) {
  const index = JSON.parse(text);
  if (typeof index?.version !== 'string' || !VERSION.test(index.version)) {
    throw new Error('The plugin index is missing a valid version');
  }
  const changes = index.changes;
  if (!Array.isArray(changes) || !changes.every((entry) => typeof entry?.version === 'string' && VERSION.test(entry.version)
    && Array.isArray(entry.changes) && entry.changes.every((line) => typeof line === 'string'))) {
    throw new Error('The plugin index has an invalid changes list');
  }
  for (const list of ['plugins', 'library']) {
    if (!Array.isArray(index?.[list]) || !index[list].every((name) => typeof name === 'string' && NAME.test(name))) {
      throw new Error(`The plugin index has an invalid ${list} list`);
    }
  }
  return index;
}

async function scriptsOf(index, read) {
  const [plugins, library] = await Promise.all([
    Promise.all(index.plugins.map(async (id) => ({ id, source: await read(`${id}.js`) }))),
    Promise.all(index.library.map(async (name) => [`readknit/${name}`, await read(`library/${name}.js`)])),
  ]);
  return { plugins, library: Object.fromEntries(library) };
}

async function updateFolder(create = false) {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(UPDATE, { create });
}

async function fileIn(folder, path, create = false) {
  const names = path.split('/');
  const file = names.pop();
  for (const name of names) folder = await folder.getDirectoryHandle(name, { create });
  return folder.getFileHandle(file, { create });
}

async function textIn(folder, path) {
  const file = await fileIn(folder, path);
  return (await file.getFile()).text();
}

async function writeIn(folder, path, text) {
  const writable = await (await fileIn(folder, path, true)).createWritable();
  await writable.write(text);
  await writable.close();
}

export async function revisionInUse() {
  try {
    return (await textIn(await updateFolder(), CURRENT)).trim() || null;
  } catch {
    return null;
  }
}

async function shipped() {
  const read = async (path) => {
    const response = await fetch(new URL(`./plugins/${path}`, import.meta.url));
    if (!response.ok) {
      throw new Error(`Missing built-in plugin file plugins/${path}. Run scripts/fetch_plugins.sh.`);
    }
    return response.text();
  };
  const index = indexOf(await read(INDEX));
  return { revision: null, version: index.version, ...await scriptsOf(index, read) };
}

async function kept(revision) {
  const folder = await (await updateFolder()).getDirectoryHandle(revision);
  if (revision.startsWith('snapshot-')) {
    return { ...JSON.parse(await textIn(folder, 'plugins.json')), revision };
  }
  const read = (path) => textIn(folder, path);
  const index = indexOf(await read(INDEX));
  return { revision, version: index.version, ...await scriptsOf(index, read) };
}

async function installedPlugins(revision) {
  const bundled = await shipped();
  if (!revision) return bundled;
  const saved = await kept(revision).catch(() => null);
  if (!saved) return bundled;
  if (!later(bundled.version, saved.version)) return saved;

  // An extension upgrade can overtake the saved collection. Retain individual
  // updates that are still newer, along with their matching helper scripts.
  const plugins = new Map(bundled.plugins.map(plugin => [plugin.id, plugin]));
  for (const plugin of saved.plugins) {
    if (plugin.release && later(plugin.release, bundled.version)) plugins.set(plugin.id, plugin);
  }
  return { ...bundled, revision, plugins: [...plugins.values()] };
}

let read = null;

export async function providedPlugins() {
  const revision = await revisionInUse();
  if (read?.revision !== revision) {
    const reading = installedPlugins(revision).catch((error) => {
      if (read?.provided === reading) {
        read = null;
      }
      throw error;
    });
    read = { revision, provided: reading };
  }
  return read.provided;
}

export async function fetchAsset(address, options) {
  let response;
  try {
    response = await fetch(address, { credentials: 'omit', ...options });
  } catch {
    throw new Error(`Couldn't reach ${address}`);
  }
  if (!response.ok) {
    throw new Error(`${address} returned HTTP ${response.status}`);
  }
  return response;
}

async function textAt(address, headers = {}) {
  return (await fetchAsset(address, { cache: 'no-store', headers })).text();
}

// Compare Git blob IDs so daily checks never download executable code.
async function blobId(source) {
  const bytes = new TextEncoder().encode(source);
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const data = new Uint8Array(header.length + bytes.length);
  data.set(header);
  data.set(bytes, header.length);
  const hash = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function repositoryFiles(repository, revision) {
  const { tree, truncated } = JSON.parse(await textAt(`${repository.trees}/${revision}?recursive=1`));
  if (truncated || !Array.isArray(tree)) throw new Error('Incomplete plugin file list');
  return new Map(tree.map(({ path, sha }) => [path, sha]));
}

// Track each format's script and literal shared imports, including nested imports.
// An unrelated release should not revive a dismissed update.
async function changesFor(id, plugin, library, files) {
  const changes = [];
  const seen = new Set();
  async function compare(path, source) {
    if (seen.has(path)) return;
    seen.add(path);
    const sha = files.get(path);
    if (!source || sha !== await blobId(source)) changes.push(`${path}:${sha}`);
    if (!source) return;
    for (const [, name] of source.matchAll(/require\s*\(\s*['"]readknit\/([a-z0-9-]+)['"]/g)) {
      await compare(`library/${name}.js`, library[`readknit/${name}`]);
    }
  }
  await compare(`${id}.js`, plugin?.source);
  return changes.join(',');
}

export async function checkPlugins(repository = REPOSITORY) {
  const revision = (await textAt(repository.head, { Accept: 'application/vnd.github.sha' })).trim();
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error(`${repository.head} did not return a valid commit hash`);
  }
  const index = indexOf(await textAt(`${repository.files}/${revision}/${INDEX}`));
  if (requiresNewerExtension(index['min-extension-version'])) return null;
  const installed = await providedPlugins();
  if (!later(index.version, installed.version)) return null;

  const files = await repositoryFiles(repository, revision);
  const updates = {};
  for (const id of index.plugins) {
    const plugin = installed.plugins.find((each) => each.id === id);
    if (!files.has(`${id}.js`)) throw new Error(`Missing ${id}.js in the plugin repository`);
    if (plugin?.release && !later(index.version, plugin.release)) continue;
    const change = await changesFor(id, plugin, plugin?.library ?? installed.library, files);
    if (change) updates[id] = change;
  }
  const ids = Object.keys(updates);
  if (!ids.length) return null;
  return { revision, version: index.version, ids, updates, changes: index.changes.filter((entry) => later(entry.version, installed.version)) };
}

export async function updatePlugins(readPlugin, revision, repository = REPOSITORY, ids, complete) {
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error('No plugin repository commit hash was specified');
  }
  const download = (path) => textAt(`${repository.files}/${revision}/${path}`);
  const index = indexOf(await download(INDEX));
  if (requiresNewerExtension(index['min-extension-version'])) {
    throw new Error(`This plugin update requires ReadKnit ${index['min-extension-version']} or later`);
  }
  if (!ids?.length || !ids.every((id) => index.plugins.includes(id))) throw new Error('Invalid plugin selection');
  const installed = await providedPlugins();
  const { plugins, library } = await scriptsOf({ ...index, plugins: ids }, download);
  for (const { id, source } of plugins) {
    let metadata;
    try {
      ({ metadata } = await readPlugin(source, library));
    } catch (error) {
      throw new Error(`${id}.js is not a valid plugin: ${error.message}`);
    }
    if (metadata.id !== id) {
      throw new Error(`${id}.js declared mismatched plugin id "${metadata.id}"`);
    }
  }
  // Publish a single snapshot only after every selected plugin has passed validation.
  // Partial installs keep the previous shared helpers for the remaining formats.
  const merged = new Map(installed.plugins.map((plugin) => [plugin.id, plugin]));
  for (const plugin of plugins) merged.set(plugin.id, { ...plugin, release: index.version, library });
  const snapshot = {
    version: complete ? index.version : installed.version,
    library: complete ? library : installed.library,
    plugins: [...merged.values()].map((plugin) => {
      if (!complete || !index.plugins.includes(plugin.id)) return plugin;
      return { id: plugin.id, source: plugin.source };
    }),
  };
  const update = await updateFolder(true);
  const name = `snapshot-${crypto.randomUUID()}`;
  const folder = await update.getDirectoryHandle(name, { create: true });
  await writeIn(folder, 'plugins.json', JSON.stringify(snapshot));
  await writeIn(update, CURRENT, name);
  if (installed.revision) await update.removeEntry(installed.revision, { recursive: true }).catch(() => {});
  return snapshot.version;
}

export async function forgetUpdate() {
  await (await navigator.storage.getDirectory()).removeEntry(UPDATE, { recursive: true }).catch(() => {});
}
