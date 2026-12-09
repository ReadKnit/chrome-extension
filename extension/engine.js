// The extension's offscreen document. It runs the engine and the library, so
// books are fetched while no page of the extension is open. The service
// worker starts it when a page requests the engine (messages.js). The
// document's URL states whether the library is the one shared with ReadKnit
// on this computer (`?library=shared`). The popup and the library page
// request from it what they show and do, and the picker in a web page tells
// it what the user picked. It accepts commands only from the extension's own
// pages and service worker. The extension's scripts in a web page run
// alongside that page, and receive nothing about the library.

import { Store } from './store.js';
import { NewBook } from './new-book.js';
import { isOwn } from './messages.js';

const store = new Store({ shared: new URLSearchParams(location.search).get('library') === 'shared' });
/** The New Book session of each tab the popup was opened over, until the tab closes */
const sessions = new Map();

function sessionOf(tabId) {
  if (!sessions.has(tabId)) {
    sessions.set(tabId, new NewBook(store));
  }
  return sessions.get(tabId);
}

/** The handler of each command. Its return value is the answer. */
const commands = {
  // The library once it has been read. The service worker asks immediately.
  state: async () => {
    await read;
    return store.state();
  },
  // The current library, which another client of a shared library may have changed.
  reload: () => store.reload(),
  shareLibrary: () => store.share(),
  unshareLibrary: () => store.unshare(),
  sharedLibraryPath: () => store.sharedPath(),
  deleteAll: ({ everything }) => store.deleteAll({ everything }),

  // New Book
  session: ({ tabId }) => ({ ...sessionOf(tabId).snapshot(), fetches: store.fetchList() }),
  // The tab closed (background.js). The fetches it started belong to the store and continue.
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
  search: ({ query }) => store.search(query),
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
    // The picker in a page: its links are added where the user is adding links.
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
