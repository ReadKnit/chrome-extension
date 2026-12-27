import { VERSION, later, requiresNewerExtension } from './plugin-version.js';

const REPOSITORY = {
  head: 'https://api.github.com/repos/ReadKnit/js-plugins/commits/main',
  blobs: 'https://api.github.com/repos/ReadKnit/js-plugins/git/blobs',
  files: 'https://raw.githubusercontent.com/ReadKnit/js-plugins',
};

export const PLUGINS_REPOSITORY = 'github.com/ReadKnit/js-plugins';

export const UPDATE = 'plugins-update';
const CURRENT = 'current';
const INDEX = 'index.json';

const NAME = /^[a-z][a-z0-9-]*$/;

function indexOf(text) {
  const index = JSON.parse(text);
  if (!Array.isArray(index.plugins) || !index.plugins.every(name => typeof name === 'string' && NAME.test(name))) {
    throw new Error('The plugin index has an invalid plugins list');
  }
  for (const [id, release] of Object.entries(index.releases ?? {})) {
    if (!index.plugins.includes(id) || !VERSION.test(release?.version) ||
        !/^[a-f0-9]{40}$/.test(release.blob) || typeof release.notes !== 'string') {
      throw new Error(`Invalid release for ${id}`);
    }
  }
  return index;
}

function scriptsOf(index, read) {
  return Promise.all(index.plugins.map(async id => ({
    id, source: await read(`${id}.js`), version: index.releases?.[id]?.version,
  })));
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
  return { revision: null, plugins: await scriptsOf(index, read) };
}

async function kept(revision) {
  const folder = await (await updateFolder()).getDirectoryHandle(revision);
  if (revision.startsWith('snapshot-')) {
    return { ...JSON.parse(await textIn(folder, 'plugins.json')), revision };
  }
  const read = (path) => textIn(folder, path);
  const index = indexOf(await read(INDEX));
  return { revision, plugins: await scriptsOf(index, read) };
}

async function installedPlugins(revision) {
  const bundled = await shipped();
  if (!revision) return bundled;
  const saved = await kept(revision).catch(() => null);
  if (!saved) return bundled;
  const plugins = new Map(bundled.plugins.map(plugin => [plugin.id, plugin]));
  for (const { id, source, version } of saved.plugins) {
    // Legacy snapshots recorded the collection number in "release". Read
    // the individual metadata literal without running a downloaded script.
    const installed = version ?? /^  version: "([0-9.]+)",$/m.exec(source)?.[1];
    const current = plugins.get(id);
    if (current && VERSION.test(installed) && (!current.version || later(installed, current.version))) {
      plugins.set(id, { id, source, version: installed });
    }
  }
  return { revision, plugins: [...plugins.values()] };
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

function offered(index, installed, id) {
  const release = index.releases?.[id];
  const current = installed.plugins.find(plugin => plugin.id === id);
  if (!current || !release || requiresNewerExtension(release['min-extension-version'])) return null;
  return !current.version || later(release.version, current.version) ? release : null;
}

export async function checkPlugins(repository = REPOSITORY) {
  const revision = (await textAt(repository.head, { Accept: 'application/vnd.github.sha' })).trim();
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error(`${repository.head} did not return a valid commit hash`);
  }
  const index = indexOf(await textAt(`${repository.files}/${revision}/${INDEX}`));
  if (requiresNewerExtension(index['min-extension-version'])) return null;
  const installed = await providedPlugins();
  const releases = {};
  for (const id of index.plugins) {
    const release = offered(index, installed, id);
    if (release) releases[id] = release;
  }
  const ids = Object.keys(releases);
  return ids.length ? { revision, ids, releases } : null;
}

export async function updatePlugins(readPlugin, revision, repository = REPOSITORY, ids) {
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
  const merged = new Map(installed.plugins.map(plugin => [plugin.id, plugin]));
  for (const id of ids) {
    const release = offered(index, installed, id);
    if (!release) throw new Error(`No compatible newer release for ${id}`);
    const source = await textAt(`${repository.blobs}/${release.blob}`, { Accept: 'application/vnd.github.raw+json' });
    if (await blobId(source) !== release.blob) throw new Error(`Unexpected file for ${id}`);
    let metadata;
    try {
      ({ metadata } = await readPlugin(source));
    } catch (error) {
      throw new Error(`${id}.js is not a valid plugin: ${error.message}`);
    }
    if (metadata.id !== id) {
      throw new Error(`${id}.js declared mismatched plugin id "${metadata.id}"`);
    }
    if (metadata.version !== release.version) throw new Error(`Unexpected version for ${id}`);
    merged.set(id, { id, source, version: metadata.version });
  }
  // Publish atomically after every selected script passes validation.
  const snapshot = { plugins: [...merged.values()] };
  const update = await updateFolder(true);
  const name = `snapshot-${crypto.randomUUID()}`;
  const folder = await update.getDirectoryHandle(name, { create: true });
  await writeIn(folder, 'plugins.json', JSON.stringify(snapshot));
  await writeIn(update, CURRENT, name);
  if (installed.revision) await update.removeEntry(installed.revision, { recursive: true }).catch(() => {});
}
