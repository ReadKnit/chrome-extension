// The plugins that ReadKnit provides (its export formats) and the library
// they share. They are the scripts of github.com/ReadKnit/js-plugins, which
// its `index.json` lists (`{version, changes, plugins: [id], library:
// [name]}`: `<id>.js`, `library/<name>.js`). The extension ships with them
// (plugins/, installed by scripts/fetch_plugins.sh). When the repository has
// a later version, the user is notified, with its changes. The update is
// installed only when the user requests it.
//
// A check reads only the repository's index. It finds the repository's
// version, and the changes of each version since the one in use (`changes`,
// latest first, each `{version, changes: [a line]}`).
//
// An update installs the revision that the check read, which is a commit of
// the repository, in full: the index at that commit, then each script it
// lists. Each plugin is read with that library and validated like a plugin
// the user adds. Only then is the revision stored in the origin private file
// system (`plugins-update/<revision>/`) and recorded as the one in use
// (`plugins-update/current`). A revision that cannot be installed leaves the
// one in use unchanged. Every page of the extension reads the same revision
// from there.

/** Where the plugins are downloaded from. `head` returns the repository's
 * current commit (its hash, as text). `files` contains the files of each
 * commit (`<files>/<commit>/<path>`). */
export const REPOSITORY = {
  head: 'https://api.github.com/repos/ReadKnit/js-plugins/commits/main',
  files: 'https://raw.githubusercontent.com/ReadKnit/js-plugins',
};

/** The repository's name, as shown to the user. */
export const PLUGINS_REPOSITORY = 'github.com/ReadKnit/js-plugins';

/** The key, in the extension's storage, of the result of the last
 * repository check (background.js): `{ checkedAt, version, available,
 * error }`.
 * - `checkedAt`: when the check ran, in seconds.
 * - `version`: the version in use.
 * - `available`: the later version the repository has (`{revision, version,
 *   changes}`, as `checkPlugins` returns it), or null when it has none.
 * - `error`: why the repository could not be checked or the update could
 *   not be installed, if that happened. */
export const PLUGINS_UPDATE = 'pluginsUpdate';

/** The key, in the extension's storage, of the location the plugins are
 * downloaded from (`{head, files}`, as in `REPOSITORY`) when it is not
 * their own repository. It is for trying plugins from another repository. */
export const PLUGINS_SOURCE = 'pluginsRepository';

export const UPDATE = 'plugins-update';
const CURRENT = 'current';
const INDEX = 'index.json';

/** The pattern of a plugin's id or a module's name. A file of the
 * repository is named after it. */
const NAME = /^[a-z][a-z0-9-]*$/;

/** The pattern of a version: three numbers. */
const VERSION = /^\d+\.\d+\.\d+$/;

/** Returns whether the version `one` is later than `other`. */
function later(one, other) {
  const [a, b] = [one, other].map((version) => version.split('.').map(Number));
  const at = a.findIndex((number, place) => number !== b[place]);
  return at !== -1 && a[at] > b[at];
}

/** Parses `text` as an index and returns it. Throws what is wrong with it. */
function indexOf(text) {
  const index = JSON.parse(text);
  if (typeof index?.version !== 'string' || !VERSION.test(index.version)) {
    throw new Error('the plugins\' index names no version');
  }
  const changes = index.changes;
  if (!Array.isArray(changes) || !changes.every((entry) => typeof entry?.version === 'string' && VERSION.test(entry.version)
    && Array.isArray(entry.changes) && entry.changes.every((line) => typeof line === 'string'))) {
    throw new Error('the plugins\' index doesn\'t say what its versions change');
  }
  for (const list of ['plugins', 'library']) {
    if (!Array.isArray(index?.[list]) || !index[list].every((name) => typeof name === 'string' && NAME.test(name))) {
      throw new Error(`the plugins' index lists no ${list}`);
    }
  }
  return index;
}

/** Returns the plugins and the library that `index` lists. Each file is
 * read with `read`, which returns the text of the file at a path. The
 * result is `{ plugins: [{id, source}], library: {[the name it is required
 * by]: source} }`. */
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

/** Returns the text of the file at `path` (its folders, then its name) in
 * `folder`. */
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

/** Returns the revision in use: the one last installed from the
 * repository, or null while the plugins are the ones the extension shipped
 * with. */
export async function revisionInUse() {
  try {
    return (await textIn(await updateFolder(), CURRENT)).trim() || null;
  } catch {
    return null;
  }
}

/** Returns the plugins the extension shipped with. */
async function shipped() {
  const read = async (path) => {
    const response = await fetch(new URL(`./plugins/${path}`, import.meta.url));
    if (!response.ok) {
      throw new Error(`the extension has no plugins/${path}: run scripts/fetch_plugins.sh`);
    }
    return response.text();
  };
  const index = indexOf(await read(INDEX));
  return { revision: null, version: index.version, ...await scriptsOf(index, read) };
}

/** Returns the stored plugins of `revision`. */
async function kept(revision) {
  const folder = await (await updateFolder()).getDirectoryHandle(revision);
  const read = (path) => textIn(folder, path);
  const index = indexOf(await read(INDEX));
  return { revision, version: index.version, ...await scriptsOf(index, read) };
}

/** The plugins last read, and their revision */
let read = null;

/** Returns the plugins that ReadKnit provides, in the order their index
 * lists them, and the library they share: `{ revision, version, plugins:
 * [{id, source}], library }`. They are those of the revision in use. When
 * there is none, or it cannot be read, they are the ones the extension
 * shipped with (`revision` null). Each revision is read once. */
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

/** Returns the text at `address`, requested without the user's session. */
async function textAt(address, headers = {}) {
  let response;
  try {
    response = await fetch(address, { credentials: 'omit', cache: 'no-store', headers });
  } catch {
    throw new Error(`${address} can't be reached`);
  }
  if (!response.ok) {
    throw new Error(`${address} answered ${response.status}`);
  }
  return response.text();
}

/** Returns the version of `repository` that is later than the one in use,
 * reading only its index: `{ revision, version, changes }`. `revision` is
 * the commit the index was read at. `changes` lists the changes of each
 * version since the one in use, latest first (`[{version, changes: [a
 * line]}]`). Returns null when the repository has no later version. Throws
 * the reason the repository could not be read. */
export async function checkPlugins(repository = REPOSITORY) {
  const revision = (await textAt(repository.head, { Accept: 'application/vnd.github.sha' })).trim();
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error(`${repository.head} names no commit`);
  }
  const index = indexOf(await textAt(`${repository.files}/${revision}/${INDEX}`));
  const { version } = await providedPlugins();
  if (!later(index.version, version)) {
    return null;
  }
  return { revision, version: index.version, changes: index.changes.filter((entry) => later(entry.version, version)) };
}

/** Installs the plugins of `revision`, a commit of `repository` that a
 * check read. It becomes the version in use. Each plugin is first read by
 * `readPlugin(source, library)`, which returns its metadata or throws the
 * reason it is not a valid plugin. Throws the reason the plugins could not
 * be installed. In that case the plugins in use stay. */
export async function updatePlugins(readPlugin, revision, repository = REPOSITORY) {
  if (!/^[0-9a-f]{7,64}$/.test(revision)) {
    throw new Error('no commit of the plugins\' repository is named');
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
      throw new Error(`${id}.js is no plugin: ${error.message}`);
    }
    if (metadata.id !== id) {
      throw new Error(`${id}.js is the plugin ${metadata.id}`);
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

/** Discards the plugins installed from the repository. The plugins are
 * again the ones the extension shipped with. */
export async function forgetUpdate() {
  await (await navigator.storage.getDirectory()).removeEntry(UPDATE, { recursive: true }).catch(() => {});
}
