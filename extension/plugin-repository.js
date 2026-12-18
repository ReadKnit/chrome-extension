import { VERSION, later, requiresNewerExtension } from './plugin-version.js';

export const REPOSITORY = {
  head: 'https://api.github.com/repos/ReadKnit/js-plugins/commits/main',
  files: 'https://raw.githubusercontent.com/ReadKnit/js-plugins',
};

export const PLUGINS_REPOSITORY = 'github.com/ReadKnit/js-plugins';

export const PLUGINS_UPDATE = 'pluginsUpdate';

export const PLUGINS_SOURCE = 'pluginsRepository';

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

async function textIn(folder, path) {
  const names = path.split('/');
  for (const name of names.slice(0, -1)) {
    folder = await folder.getDirectoryHandle(name);
  }
  return (await (await folder.getFileHandle(names.at(-1))).getFile()).text();
}

async function writeIn(folder, path, text) {
  const names = path.split('/');
  for (const name of names.slice(0, -1)) {
    folder = await folder.getDirectoryHandle(name, { create: true });
  }
  const writable = await (await folder.getFileHandle(names.at(-1), { create: true })).createWritable();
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
  const read = (path) => textIn(folder, path);
  const index = indexOf(await read(INDEX));
  return { revision, version: index.version, ...await scriptsOf(index, read) };
}

let read = null;

export async function providedPlugins() {
  const revision = await revisionInUse();
  if (read?.revision !== revision) {
    const reading = (revision === null ? shipped() : kept(revision).catch(shipped)).catch((error) => {
      if (read?.provided === reading) {
        read = null;
      }
      throw error;
    });
    read = { revision, provided: reading };
  }
  return read.provided;
}

async function textAt(address, headers = {}) {
  let response;
  try {
    response = await fetch(address, { credentials: 'omit', cache: 'no-store', headers });
  } catch {
    throw new Error(`Couldn't reach ${address}`);
  }
  if (!response.ok) {
    throw new Error(`${address} returned HTTP ${response.status}`);
  }
  return response.text();
}

export async function checkPlugins(repository = REPOSITORY) {
  const revision = (await textAt(repository.head, { Accept: 'application/vnd.github.sha' })).trim();
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error(`${repository.head} did not return a valid commit hash`);
  }
  const index = indexOf(await textAt(`${repository.files}/${revision}/${INDEX}`));
  if (requiresNewerExtension(index['min-extension-version'])) {
    return null;
  }
  const { version } = await providedPlugins();
  if (!later(index.version, version)) {
    return null;
  }
  return { revision, version: index.version, changes: index.changes.filter((entry) => later(entry.version, version)) };
}

export async function updatePlugins(readPlugin, revision, repository = REPOSITORY) {
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error('No plugin repository commit hash was specified');
  }
  const texts = new Map();
  const download = async (path) => {
    texts.set(path, await textAt(`${repository.files}/${revision}/${path}`));
    return texts.get(path);
  };
  const index = indexOf(await download(INDEX));
  if (requiresNewerExtension(index['min-extension-version'])) {
    throw new Error(`This plugin update requires ReadKnit ${index['min-extension-version']} or later`);
  }
  const { plugins, library } = await scriptsOf(index, download);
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
  const update = await updateFolder(true);
  await update.removeEntry(revision, { recursive: true }).catch(() => {});
  const folder = await update.getDirectoryHandle(revision, { create: true });
  for (const [path, text] of texts) {
    await writeIn(folder, path, text);
  }
  await writeIn(update, CURRENT, revision);
  for await (const [name, handle] of update.entries()) {
    if (handle.kind === 'directory' && name !== revision) {
      await update.removeEntry(name, { recursive: true }).catch(() => {});
    }
  }
  return index.version;
}

export async function forgetUpdate() {
  await (await navigator.storage.getDirectory()).removeEntry(UPDATE, { recursive: true }).catch(() => {});
}
