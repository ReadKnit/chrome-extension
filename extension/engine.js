// Offscreen engine document. Hosts the WebAssembly engine and library so books
// can be fetched even when no extension UI page is open. Started on demand by
// the service worker (`messages.js`). Accepts `?library=shared` to connect to
// the shared local `rknit` library instead of browser storage. Commands are
// accepted only from the extension's own pages and service worker; the sole
// message accepted from web tabs is `picker.js`'s `picked` selection.

import { Store } from './store.js';
import { NewBook } from './new-book.js';
import { isOwn } from './messages.js';

const store = new Store({ shared: new URLSearchParams(location.search).get('library') === 'shared' });
/** Per-tab New Book sessions, kept until the tab closes. */
const sessions = new Map();

function sessionOf(tabId) {
  if (!sessions.has(tabId)) {
    sessions.set(tabId, new NewBook(store));
  }
  return sessions.get(tabId);
}

/** Engine command handlers; each returns the response value. */
const commands = {
  ready: () => true,
  // Library snapshot once initial load finishes (queried immediately by the service worker).
  state: async () => {
    await read;
    return store.state();
  },
  // Reload from storage (external clients may edit a shared library).
  reload: () => store.reload(),
  shareLibrary: () => store.share(),
  unshareLibrary: () => store.unshare(),
  mcpAccess: (request) => store.mcpAccess(request),
  sharedLibraryPath: () => store.sharedPath(),
  deleteAll: ({ everything }) => store.deleteAll({ everything }),

  // New Book
  session: ({ tabId }) => ({ ...sessionOf(tabId).snapshot(), fetches: store.fetchList() }),
  // Clean up tab session when closed (active fetches belong to the store and continue).
  closeSession: ({ tabId }) => { sessions.delete(tabId); },
  open: ({ tabId, page }) => sessionOf(tabId).open(page),
  lookAgain: ({ tabId, page }) => { sessionOf(tabId).lookAgain(page); },
  select: ({ tabId, id }) => sessionOf(tabId).select(id),
  setChecked: ({ tabId, id, checked }) => sessionOf(tabId).setChecked(id, checked),
  checkAll: ({ tabId }) => sessionOf(tabId).checkAll(),
  uncheckAll: ({ tabId }) => sessionOf(tabId).uncheckAll(),
  move: ({ tabId, id, beside, below }) => sessionOf(tabId).move(id, beside, below),
  step: ({ tabId, id, down }) => sessionOf(tabId).step(id, down),
  beginAdding: ({ tabId, id, below }) => sessionOf(tabId).beginAdding(id, below),
  cancelAdding: ({ tabId }) => sessionOf(tabId).cancelAdding(),
  addLinks: ({ tabId, text }) => sessionOf(tabId).addLinks(text),
  followInternalLinks: ({ tabId, follow }) => sessionOf(tabId).setFollowInternalLinks(follow),
  fetchPages: ({ tabId }) => sessionOf(tabId).fetchPages(),
  dismissFetch: ({ id }) => store.dismiss(id),
  cancelFetch: ({ id }) => store.cancel(id),

  // The books
  outline: ({ id }) => store.outline(id),
  search: ({ query, all }) => store.search(query, all),
  update: ({ id, details }) => store.update(id, details),
  delete: ({ id }) => store.delete(id),
  refetch: ({ id }) => store.refetch(id),
  retryMissing: ({ id }) => store.retryMissing(id),
  newPages: ({ id, unasked }) => store.newPages(id, unasked),
  preview: ({ id, css, plugin }) => store.preview(id, css ?? '', plugin),
  exportBundle: ({ id, config, css, plugins }) => store.exportBundle(id, config ?? null, css ?? '', plugins ?? []),
  exportBooks: ({ ids, config, css, plugins }) => store.exportBooks(ids, config ?? null, css ?? {}, plugins ?? []),
  readPlugin: ({ source }) => store.plugin(source),
  checkPlugins: ({ repository }) => store.checkPlugins(repository),
  updatePlugins: ({ revision, repository }) => store.updatePlugins(revision, repository),
  forgetPluginsUpdate: () => store.forgetPluginsUpdate(),
  listTokenizers: () => store.listTokenizers(),
  pullTokenizer: ({ spec }) => store.pullTokenizer(spec),
  importTokenizer: ({ filename, text }) => store.importTokenizer({ filename, text }),
  deleteTokenizer: ({ id }) => store.deleteTokenizer(id),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let work;
  if (message.type === 'picked' && sender.tab) {
    // Links picked on the page by picker.js; insert them into the tab's active add row.
    work = sessionOf(sender.tab.id).picked(message).then((count) => ({ count }));
  } else if (message.to === 'engine' && isOwn(sender) && Object.hasOwn(commands, message.command)) {
    work = Promise.resolve().then(() => commands[message.command](message));
  } else {
    return false;
  }
  work.then(
    (value) => sendResponse({ value }),
    (error) => sendResponse({ error: error.message ?? String(error), code: error.code }),
  );
  return true;
});

const read = store.reload();
