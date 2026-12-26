const TIME = { describe: 5_000, render: 60_000 };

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
        throw new Error(`Unknown ReadKnit plugin module ${JSON.stringify(name)}`);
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
        throw new Error('Script does not export a valid plugin (expected module.exports = { metadata, render })');
      }
      if (ask === 'describe') {
        postMessage({ value: { metadata: plugin.metadata, chrome: plugin.chrome ?? null } });
        return;
      }
      const capabilities = {
        downloader(id) {
          if (!Object.prototype.hasOwnProperty.call(assets, id)) {
            throw new Error(`Plugin did not declare asset dependency ${JSON.stringify(id)}`);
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

const running = new Map();

function answer({ id, ask, source, document, assets, extension, library }) {
  const worker = new Worker(script);
  return new Promise((resolve) => {
    const done = (reply) => {
      clearTimeout(timer);
      running.delete(id);
      worker.terminate();
      resolve(reply);
    };
    const timer = setTimeout(
      () => done({ error: `${ask === 'describe' ? 'Plugin script' : 'Plugin'} timed out after ${TIME[ask] / 1000} s` }),
      TIME[ask],
    );
    running.set(id, () => done(null));
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = (event) => {
      event.preventDefault();
      done({ error: event.message || 'Plugin execution failed' });
    };
    try {
      worker.postMessage({ ask, source, document, assets, extension, library });
    } catch (error) {
      done({ error: error.message });
    }
  });
}

window.addEventListener('message', async (event) => {
  if (event.source !== window.parent) {
    return;
  }
  const { id, cancel } = event.data ?? {};
  if (cancel != null) return running.get(cancel)?.();
  const reply = await answer(event.data);
  if (reply) window.parent.postMessage({ id, ...reply }, '*');
});
window.parent.postMessage({ ready: true }, '*');
