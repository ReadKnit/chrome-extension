import { exportStep } from './export-job.js';

const STARTING = 10_000;

let frame = null;
let asked = 0;
const waiting = new Map();

function sandbox() {
  frame ??= new Promise((resolve, reject) => {
    const element = document.createElement('iframe');
    element.src = 'sandbox.html';
    element.hidden = true;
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

let helpers;
async function bundledLibrary() {
  const names = ['document', 'html', 'markdown', 'pkb', 'reader'];
  return Object.fromEntries(await Promise.all(names.map(async name => {
    const response = await fetch(new URL(`./plugin-library/${name}.js`, import.meta.url));
    if (!response.ok) throw new Error(`Missing bundled module readknit/${name}`);
    return [`readknit/${name}`, await response.text()];
  })));
}

async function ask(question, signal) {
  helpers ??= bundledLibrary().catch(error => {
    helpers = null;
    throw error;
  });
  const [window, scripts] = await Promise.all([sandbox(), helpers]);
  const id = ++asked;
  try {
    // The sandbox has its own worker deadlines. Also bound a missing reply
    // from the frame itself, including while loading the list of formats.
    return await exportStep(signal, 'waiting for the plugin sandbox', () => new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      window.postMessage({ id, library: scripts, ...question }, '*');
    }), question.ask === 'describe' ? 15_000 : 75_000);
  } finally {
    if (waiting.delete(id)) window.postMessage({ cancel: id }, '*');
  }
}

export const describedBy = (source) => ask({ ask: 'describe', source });

export const renderingOf = (source, document, assets, extension, signal) =>
  ask({ ask: 'render', source, document, assets, extension }, signal);
