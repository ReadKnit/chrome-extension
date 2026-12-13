// Host bridge inside the offscreen document for executing plugins in the
// hidden sandboxed iframe (`sandbox.html` / `sandbox.js`). Lazily boots the
// sandbox on first use and dispatches `describe` and `render` requests via
// `postMessage`.

import { providedPlugins } from './plugin-repository.js';

/** Startup timeout for the sandbox iframe (ms). */
const STARTING = 10_000;

let frame = null;
let asked = 0;
/** Pending sandbox RPC requests keyed by numeric ID. */
const waiting = new Map();

/** Lazily mounts `sandbox.html` and resolves with its `contentWindow` once ready. */
function sandbox() {
  frame ??= new Promise((resolve, reject) => {
    const element = document.createElement('iframe');
    element.src = 'sandbox.html';
    element.hidden = true;
    // Clean up listener if the sandbox fails to start before the timeout.
    const listening = new AbortController();
    const timer = setTimeout(() => {
      frame = null;
      listening.abort();
      element.remove();
      reject(Object.assign(new Error(`Plugin sandbox failed to start within ${STARTING / 1000} s`), { code: 'unspecified' }));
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

/** Sends a request to the sandbox alongside `library` (defaulting to the
 * active built-in shared `readknit/*` library from `plugin-repository.js`). */
async function ask(question, library = null) {
  const [window, scripts] = await Promise.all([sandbox(), library ?? providedPlugins().then((provided) => provided.library)]);
  const id = ++asked;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    window.postMessage({ id, library: scripts, ...question }, '*');
  });
}

/** Evaluates plugin script `source` and returns its `{ metadata, chrome }`,
 * optionally against an explicit `library` map. */
export const describedBy = (source, library = null) => ask({ ask: 'describe', source }, library);

/** Executes `source`'s `render()` against `document`, approved `assets`, and
 * `readknit-chrome` `extension` context, returning `[[path, data]]`. */
export const renderingOf = (source, document, assets, extension) => ask({ ask: 'render', source, document, assets, extension });
