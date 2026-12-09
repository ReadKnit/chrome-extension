// The page where plugins run: the extension's sandboxed page (the
// manifest's `sandbox`), in a frame of the engine's document
// (plugin-host.js). It has its own origin. Its content security policy
// lets it run a plugin's script and access nothing else: no network, no
// extension API, and none of the extension's storage. The engine's document
// asks it questions: a plugin's description of itself, or its rendering of
// a book. Each question is answered by a separate worker, which runs the
// plugin's script from scratch. The worker is terminated when it takes too
// long, so a plugin that never returns blocks nothing.
//
// A plugin renders according to ReadKnit's contract (`ReadKnitPlugin`):
// `render(document, capabilities, output)`. It receives the book as the
// library stores it, the assets the user approved for it (downloaded by the
// extension, as data), and an output whose writes go back to the engine.

/** The time a plugin may take, in ms: to describe itself, and to render a book. */
const TIME = { describe: 5_000, render: 60_000 };

/** The worker's code. A plugin's script is the body of a function of
 * `module`, `exports` and `require`, which sets `module.exports`. So is
 * each module of the library that the extension provides to plugins
 * (`library`, scripts by name, which arrive with the question).
 * `require("readknit/<name>")` returns a module of the library, which is
 * run once. `require("readknit-chrome")` returns what the extension itself
 * provides to a plugin when it renders (`extension`). */
function runner() {
  let library = {};
  const modules = new Map();
  const load = (source) => {
    const module = { exports: {} };
    new Function('module', 'exports', 'require', source)(module, module.exports, require);
    return module.exports;
  };
  function require(name) {
    if (!modules.has(name)) {
      if (!Object.prototype.hasOwnProperty.call(library, name)) {
        throw new Error(`ReadKnit provides plugins no module ${JSON.stringify(name)}`);
      }
      modules.set(name, load(library[name]));
    }
    return modules.get(name);
  }
  onmessage = async ({ data: { ask, source, document, assets, extension, library: scripts } }) => {
    try {
      library = scripts ?? {};
      if (extension) {
        modules.set('readknit-chrome', extension);
      }
      const plugin = load(source);
      if (typeof plugin?.metadata !== 'object' || plugin.metadata === null || typeof plugin.render !== 'function') {
        throw new Error('the script sets no plugin: a plugin sets module.exports to its metadata and its render function');
      }
      if (ask === 'describe') {
        // The plugin may or may not export a manifest for this extension.
        postMessage({ value: { metadata: plugin.metadata, chrome: plugin.chrome ?? null } });
        return;
      }
      const capabilities = {
        downloader(id) {
          if (!Object.prototype.hasOwnProperty.call(assets, id)) {
            throw new Error(`The plugin depends on no ${JSON.stringify(id)}`);
          }
          return { download: () => assets[id].slice() };
        },
      };
      const written = [];
      const output = {
        write: (path, data) => { written.push([String(path), data]); },
        zip: (path, files) => { written.push([String(path), [...files].map(([name, data]) => [String(name), data])]); },
      };
      await plugin.render(document, capabilities, output);
      postMessage({ value: written });
    } catch (error) {
      postMessage({ error: error?.message ?? String(error) });
    }
  };
}

const script = URL.createObjectURL(new Blob([`(${runner})()`], { type: 'text/javascript' }));

/** Returns the answer to `question`, `{value}` or `{error}`, from a separate worker. */
function answer({ ask, source, document, assets, extension, library }) {
  const worker = new Worker(script);
  return new Promise((resolve) => {
    const done = (reply) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(reply);
    };
    const timer = setTimeout(
      () => done({ error: `${ask === 'describe' ? 'its script' : 'it'} didn't finish in ${TIME[ask] / 1000} s` }),
      TIME[ask],
    );
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = (event) => {
      event.preventDefault();
      done({ error: event.message || 'it failed' });
    };
    worker.postMessage({ ask, source, document, assets, extension, library });
  });
}

window.addEventListener('message', async (event) => {
  if (event.source !== window.parent) {
    return;
  }
  const { id, ...question } = event.data ?? {};
  window.parent.postMessage({ id, ...(await answer(question)) }, '*');
});
window.parent.postMessage({ ready: true }, '*');
