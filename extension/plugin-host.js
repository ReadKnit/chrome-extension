// Runs plugins for the engine's document. A plugin runs in the extension's
// sandboxed page (sandbox.js), in a separate frame. The frame is started the
// first time a plugin is needed. It is queried by message for a plugin's
// description of itself, or for what the plugin writes for a book.

import { providedPlugins } from './plugin-repository.js';

/** The time the sandbox may take to start, in ms. */
const STARTING = 10_000;

let frame = null;
let asked = 0;
/** The questions sent and not yet answered, keyed by their number */
const waiting = new Map();

/** Returns the sandbox's window, once its page reports that it is ready. */
function sandbox() {
  frame ??= new Promise((resolve, reject) => {
    const element = document.createElement('iframe');
    element.src = 'sandbox.html';
    element.hidden = true;
    // Stop listening to a sandbox that did not start.
    const listening = new AbortController();
    const timer = setTimeout(() => {
      frame = null;
      listening.abort();
      element.remove();
      reject(Object.assign(new Error(`the plugins' sandbox didn't start in ${STARTING / 1000} s`), { code: 'unspecified' }));
    }, STARTING);
    window.addEventListener('message', (event) => {
      if (event.source !== element.contentWindow) {
        return;
      }
      const { id, ready, value, error } = event.data ?? {};
      if (ready) {
        clearTimeout(timer);
        resolve(element.contentWindow);
        return;
      }
      const question = waiting.get(id);
      waiting.delete(id);
      if (error !== undefined) {
        question?.reject(Object.assign(new Error(error), { code: 'unspecified' }));
      } else {
        question?.resolve(value);
      }
    }, { signal: listening.signal });
    document.body.append(element);
  });
  return frame;
}

/** Sends `question` to the sandbox and returns its answer. The plugin's
 * script runs with `library`, which the plugin requires as
 * `readknit/<name>`. When no library is given, it is the library shared by
 * the plugins ReadKnit provides (plugin-repository.js). */
async function ask(question, library = null) {
  const [window, scripts] = await Promise.all([sandbox(), library ?? providedPlugins().then((provided) => provided.library)]);
  const id = ++asked;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    window.postMessage({ id, library: scripts, ...question }, '*');
  });
}

/** Returns the description that the plugin with script `source` gives of
 * itself: `{ metadata, chrome }`. `chrome` is its manifest for this
 * extension, if it exports one. The script runs with `library`, when one
 * is given. */
export const describedBy = (source, library = null) => ask({ ask: 'describe', source }, library);

/** Returns what the plugin with script `source` writes for `document`. The
 * plugin receives `assets` (`{[approval id]: Uint8Array}`) and `extension`,
 * which is what the extension provides to its plugins
 * (`require("readknit-chrome")`). The result is `[[path, data]]`, where
 * `data` is text, bytes, or `[[path in the zip, data]]` for files zipped
 * into one. */
export const renderingOf = (source, document, assets, extension) => ask({ ask: 'render', source, document, assets, extension });
