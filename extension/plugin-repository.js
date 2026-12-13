// Built-in export plugins and shared helper modules from
// github.com/ReadKnit/js-plugins, indexed by `index.json` (`{ version, changes,
// plugins: [id], library: [name] }`). Bundled in `extension/plugins/` via
// `scripts/fetch_plugins.sh`, with opt-in updates from GitHub.
//
// Update checks fetch only the latest commit hash and `index.json` to compare
// versions and collect changelog entries since the active version.
//
// Installing an update downloads every file at that exact commit, validates
// each plugin against that commit's library in the sandbox, writes them to
// OPFS (`plugins-update/<commit>/`), and atomically flips `plugins-update/current`.
// Failed validations abort without modifying active plugins.

/** Remote endpoints for built-in plugin updates (`head` returns the latest
 * commit SHA; `files` serves raw files at `<files>/<commit>/<path>`). */
export const REPOSITORY = {
  head: 'https://api.github.com/repos/ReadKnit/js-plugins/commits/main',
  files: 'https://raw.githubusercontent.com/ReadKnit/js-plugins',
};

/** Display name of the official built-in plugin repository. */
export const PLUGINS_REPOSITORY = 'github.com/ReadKnit/js-plugins';

/** `chrome.storage.local` key storing the latest update-check record
 * (`{ checkedAt, version, available, error }`):
 * - `checkedAt`: Unix timestamp in seconds.
 * - `version`: currently active built-in plugin version.
 * - `available`: `{ revision, version, changes }` when an update exists, else null.
 * - `error`: last check or update failure message, if any. */
export const PLUGINS_UPDATE = 'pluginsUpdate';

/** Optional `chrome.storage.local` override (`{ head, files }`) for testing
 * plugin updates against a custom repository endpoint. */
export const PLUGINS_SOURCE = 'pluginsRepository';

export const UPDATE = 'plugins-update';
const CURRENT = 'current';
const INDEX = 'index.json';

/** Allowed pattern for plugin IDs and shared library module names. */
const NAME = /^[a-z][a-z0-9-]*$/;

/** Semver `major.minor.patch` pattern. */
const VERSION = /^\d+\.\d+\.\d+$/;

/** Returns true if semver `one` is strictly greater than `other`. */
function later(one, other) {
  const [a, b] = [one, other].map((version) => version.split('.').map(Number));
  const at = a.findIndex((number, place) => number !== b[place]);
  return at !== -1 && a[at] > b[at];
}

/** Parses and validates a plugin `index.json` payload. */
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

/** Loads all plugin and shared library scripts declared in `index` using `read(path)`. */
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

/** Reads UTF-8 text from nested `path` inside OPFS directory `folder`. */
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

/** Returns the active downloaded commit SHA, or null when using bundled plugins. */
export async function revisionInUse() {
  try {
    return (await textIn(await updateFolder(), CURRENT)).trim() || null;
  } catch {
    return null;
  }
}

/** Loads the built-in plugins bundled inside `extension/plugins/`. */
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

/** Loads the downloaded built-in plugins cached in OPFS for `revision`. */
async function kept(revision) {
  const folder = await (await updateFolder()).getDirectoryHandle(revision);
  const read = (path) => textIn(folder, path);
  const index = indexOf(await read(INDEX));
  return { revision, version: index.version, ...await scriptsOf(index, read) };
}

/** Cached active built-in plugin bundle and its revision. */
let read = null;

/** Returns the active built-in plugins and shared library (`{ revision, version,
 * plugins, library }`), falling back to bundled plugins if no update is active
 * or cached files cannot be read. Memoized per revision. */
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

/** Fetches UTF-8 text from `address` without cookies or HTTP caching. */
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

/** Checks `repository` for a newer built-in plugin release by fetching only the
 * head commit SHA and `index.json`. Returns `{ revision, version, changes }` or
 * null if already up to date. */
export async function checkPlugins(repository = REPOSITORY) {
  const revision = (await textAt(repository.head, { Accept: 'application/vnd.github.sha' })).trim();
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error(`${repository.head} did not return a valid commit hash`);
  }
  const index = indexOf(await textAt(`${repository.files}/${revision}/${INDEX}`));
  const { version } = await providedPlugins();
  if (!later(index.version, version)) {
    return null;
  }
  return { revision, version: index.version, changes: index.changes.filter((entry) => later(entry.version, version)) };
}

/** Downloads and validates every plugin and library script at commit `revision`
 * via `readPlugin(source, library)`, then writes them to OPFS and activates
 * `revision`. Leaves active plugins untouched if any validation fails. */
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

/** Removes downloaded plugin updates from OPFS, reverting to bundled plugins. */
export async function forgetUpdate() {
  await (await navigator.storage.getDirectory()).removeEntry(UPDATE, { recursive: true }).catch(() => {});
}
