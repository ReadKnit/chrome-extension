import { Store } from './store.js';
import { NewBook } from './new-book.js';
import { saveSample } from './sample.js';
import { isOwn } from './messages.js';
import { enabledPlugins } from './plugins.js';
import { exportControl, runExport, exportStep } from './export-job.js';

const store = new Store();
const sessions = new Map();
let sample;

function sessionOf(tabId) {
  if (!sessions.has(tabId)) {
    sessions.set(tabId, new NewBook(store, () => {
      chrome.runtime.sendMessage({ type: 'discovered', tabId }).catch(() => {});
    }));
  }
  return sessions.get(tabId);
}

async function submitPages({ tabId, selection, choice, formats, settings, css, exportOnly }) {
  await exportStep(null, 'opening the library', () => read);
  const session = sessionOf(tabId);
  if (!session.page) session.restore(selection);
  if (session.page.url !== selection.page.url) {
    throw new Error('The page selection changed. Reopen ReadKnit and choose the pages again.');
  }
  // A new scan may have finished since Apply. Use only the submitted pages.
  const book = new NewBook(store);
  book.restore(selection);
  if (!exportOnly && (!choice || choice.replacing != null)) {
    const matches = await exportStep(null, 'checking for existing books', () => book.matchingBooks());
    if (!choice && matches.length) return matches;
    if (choice && !matches.some(match => match.id === choice.replacing)) {
      throw new Error('The saved book changed. Check your library and try again.');
    }
  }
  const job = { ...choice, exportOnly };
  if (formats) {
    const enabled = await exportStep(null, 'loading export formats', () =>
      enabledPlugins({ settings, describe: (source, library) => store.plugin(source, library) }));
    job.plugins = enabled.filter(({ metadata }) => formats.includes(metadata.id));
    if (job.plugins.length !== formats.length) throw new Error('Export formats changed. Reopen ReadKnit to refresh.');
    job.css = css;
  }
  book.fetchPages(job);
  return [];
}

const commands = {
  ready: () => true,
  sample: async () => {
    await read;
    return sample ??= saveSample(store).finally(() => { sample = null; });
  },
  state: async () => {
    await read;
    return store.state();
  },
  mcpRead: async ({ query, allowed }) => {
    await read;
    return store.engine.call('mcpRead', [query, allowed]);
  },
  deleteAll: ({ everything }) => store.deleteAll({ everything }),

  fetches: () => store.fetchList(),
  fetchLinks: ({ id, offset }) => store.fetchLinks(id, offset),
  session: ({ tabId }) => ({ ...sessionOf(tabId).snapshot(), fetches: store.fetchList() }),
  closeSession: ({ tabId }) => { sessions.delete(tabId); },
  open: ({ tabId, page }) => sessionOf(tabId).open(page),
  lookAgain: ({ tabId, page }) => { sessionOf(tabId).lookAgain(page); },
  setChecked: ({ tabId, id, checked }) => sessionOf(tabId).setChecked(id, checked),
  checkAll: ({ tabId, checked }) => sessionOf(tabId).checkAll(checked),
  move: ({ tabId, id, beside, below }) => sessionOf(tabId).move(id, beside, below),
  step: ({ tabId, id, down }) => sessionOf(tabId).step(id, down),
  beginAdding: ({ tabId, id, below }) => sessionOf(tabId).beginAdding(id, below),
  cancelAdding: ({ tabId }) => sessionOf(tabId).cancelAdding(),
  addLinks: ({ tabId, text }) => sessionOf(tabId).addLinks(text),
  followInternalLinks: ({ tabId, follow }) => sessionOf(tabId).setFollowInternalLinks(follow),
  submitPages: async request => {
    try {
      return await submitPages(request);
    } catch (error) {
      // Apply may have closed the popup before a job could be created.
      // Keep setup errors with the other dismissible download results.
      if (request.formats && !store.resetting) {
        const { title, url } = request.selection.page;
        const failed = store.newFetch(title || url);
        failed.state = 'failed';
        failed.reason = error.message;
        failed.exportOnly = request.exportOnly;
        store.changed();
      }
      throw error;
    }
  },
  fetchPages: ({ tabId, choice }) => sessionOf(tabId).fetchPages(choice),
  dismissFetch: ({ id }) => store.dismiss(id),
  cancelFetch: ({ id }) => store.cancel(id),

  outline: ({ id }) => store.outline(id),
  search: ({ query }) => store.search(query),
  update: ({ id, details }) => store.update(id, details),
  delete: async ({ ids, collection }) => {
    const failed = await store.deleteBooks(ids);
    return { failed, remaining: collection ? store.books.map(({ id }) => id) : undefined, errorMessage: store.errorMessage };
  },
  refetch: ({ id }) => store.refetch(id),
  retryMissing: ({ id }) => store.retryMissing(id),
  newPages: ({ id, unasked, withTitles }) => store.newPages(id, unasked, withTitles),
  headings: ({ id, order }) => store.engine.call('headings', [id, order]),
  chapter: ({ id, order }) => store.chapter(id, order),
  exportBooks: async ({ ids, css, plugins }, signal) => {
    await exportStep(signal, 'opening the library', () => read);
    if (store.errorMessage) throw new Error(store.errorMessage);
    return store.exportBooks(ids, css, plugins, signal);
  },
  readPlugin: ({ source, library }) => store.plugin(source, library),
  checkPlugins: ({ repository }) => store.checkPlugins(repository),
  updatePlugins: ({ revision, repository, ids, complete }) => store.updatePlugins(revision, repository, ids, complete),
  forgetPluginsUpdate: () => store.forgetPluginsUpdate(),
  listTokenizers: () => store.listTokenizers(),
  pullTokenizer: ({ spec }) => store.pullTokenizer(spec),
  importTokenizer: ({ filename, text }) => store.importTokenizer({ filename, text }),
  deleteTokenizer: ({ id }) => store.deleteTokenizer(id),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let work;
  if (message.type === 'picked' && sender.tab) {
    work = sessionOf(sender.tab.id).picked(message).then((count) => ({ count }));
  } else if (message.to === 'engine' && isOwn(sender)) {
    if (exportControl(message, sendResponse)) return false;
    if (message.jobId && ['exportBooks', 'submitPages'].includes(message.command)) {
      runExport(message.jobId, async signal => ({ value: await commands[message.command](message, signal) }), sendResponse);
      return true;
    }
    if (!Object.hasOwn(commands, message.command)) return false;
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
