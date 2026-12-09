// The page's side of the engine. It starts the engine's worker, passes calls
// to it, and answers the worker's requests: the pages and files its
// downloads load, and the output of the plugins that an export renders. The
// worker waits for each answer on `control` and reads it from `data`. Both
// are memory shared between the page and the worker, which requires the
// page to be cross-origin isolated. The manifest makes the extension's
// pages cross-origin isolated.

/** The index in `control` of the state of the worker's wait. */
export const STATE = 0;
/** The index in `control` of the answer's length, in bytes of `data`. */
export const LENGTH = 1;
export const WAITING = 0;
const DONE = 1;
export const FAILED = 2;

/** Encodes what a plugin wrote as bytes for the worker. `written` is
 * `[[path, data]]`, where `data` is text, bytes, or `[[path in the zip,
 * data]]`. The encoding is: the header's length (4 bytes); the header
 * (JSON: each path and, for zipped files, the path of each file in the
 * zip); then, for every file in order, its length (4 bytes) and its bytes. */
function encodeWrites(written) {
  const bytes = (data) => (typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data));
  const header = [];
  const files = [];
  for (const [path, data] of written) {
    if (Array.isArray(data)) {
      header.push([path, data.map(([name]) => name)]);
      files.push(...data.map(([, entry]) => bytes(entry)));
    } else {
      header.push([path, null]);
      files.push(bytes(data));
    }
  }
  const head = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + head.length + files.reduce((length, file) => length + 4 + file.length, 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, head.length);
  out.set(head, 4);
  let at = 4 + head.length;
  for (const file of files) {
    view.setUint32(at, file.length);
    out.set(file, at + 4);
    at += 4 + file.length;
  }
  return out;
}

/** Decodes the output of `encodeWrites`. Returns `[[path, Uint8Array or
 * [[path in the zip, Uint8Array]]]]`. */
export function decodeWrites(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
  let at = 4 + length;
  const next = () => {
    const size = view.getUint32(at);
    const file = bytes.subarray(at + 4, at + 4 + size);
    at += 4 + size;
    return file;
  };
  return header.map(([path, zipped]) => [path, zipped === null ? next() : zipped.map((name) => [name, next()])]);
}

/** The largest answer the worker may receive: a page, an image, or what a
 * plugin wrote. */
const MAX_ANSWER = 1 << 30;

/** The engine, running in a worker. `call` resolves with the call's return
 * value, or rejects with an Error that has a `code`.
 *
 * A call that downloads uses the `loader` passed with it, and reports its
 * progress to `observer`. The loader has:
 * - `page(url)` and `file(url)`: return promises of a page's HTML and a
 *   file's bytes. They reject with an Error that has a `code` or the HTTP
 *   `status`, and the number of seconds its `retryAfter` asked to wait.
 * - `willDownload(urls)`: notified of the URLs about to be requested.
 * - `hold(site, seconds)`: notified that a site must not be requested for a
 *   while, or not any more.
 * - `courtesy`: what the read respects.
 *
 * A call that exports to a plugin's format has the loader render it:
 * `render(plugin, document, assets)` returns a promise of what the plugin
 * with that id writes for `document`, given `assets`. */
export class Engine {
  constructor() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.control = new Int32Array(new SharedArrayBuffer(8));
    this.data = new SharedArrayBuffer(1 << 20, { maxByteLength: MAX_ANSWER });
    this.worker.postMessage({ type: 'bridge', control: this.control.buffer, data: this.data });
    this.calls = new Map();
    this.next = 1;
    this.worker.onmessage = ({ data: message }) => this.received(message);
  }

  /** Terminates the worker immediately and rejects every pending call with
   * `reason`. A stopped worker accepts no more calls. */
  stop(reason) {
    this.worker.terminate();
    for (const { reject, loader } of this.calls.values()) {
      loader?.abort?.();
      reject(Object.assign(new Error(reason), { code: 'unspecified' }));
    }
    this.calls.clear();
  }

  call(method, args = [], { loader, observer } = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject, loader, observer });
      this.worker.postMessage({ id, method, args, courtesy: loader?.courtesy });
    });
  }

  received(message) {
    const call = this.calls.get(message.id ?? message.call);
    switch (message.type) {
      case 'result':
        this.calls.delete(message.id);
        if (message.error) {
          call.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        } else {
          call.resolve(message.result);
        }
        break;
      case 'load':
        this.load(call?.loader, message);
        break;
      case 'progress':
        call?.observer?.(message);
        break;
      case 'willDownload':
        call?.loader?.willDownload?.(message.urls);
        break;
      case 'hold':
        call?.loader?.hold?.(message.site, message.seconds);
        break;
    }
  }

  /** Answers a request from the worker: the page or file at `url`, or what
   * `plugin` writes for `document`, given `assets`. */
  async load(loader, { kind, url, plugin, document, assets }) {
    const asked = kind === 'render' ? `what the ${plugin} plugin wrote` : url;
    let answer;
    let state = DONE;
    try {
      if (!loader) {
        throw Object.assign(new Error(`Nothing loads ${asked} for this call`), { code: 'unspecified' });
      }
      if (kind === 'page') {
        answer = new TextEncoder().encode(await loader.page(url));
      } else if (kind === 'file') {
        answer = await loader.file(url);
      } else {
        answer = encodeWrites(await loader.render(plugin, document, assets));
      }
    } catch (error) {
      state = FAILED;
      answer = new TextEncoder().encode(JSON.stringify({
        message: error.message ?? String(error), code: error.code, status: error.status, retryAfter: error.retryAfter,
      }));
    }
    if (answer.byteLength > this.data.byteLength) {
      if (answer.byteLength > MAX_ANSWER) {
        state = FAILED;
        answer = new TextEncoder().encode(JSON.stringify({ message: `${asked} is too large to read`, code: 'unspecified' }));
      } else {
        this.data.grow(answer.byteLength);
      }
    }
    new Uint8Array(this.data).set(answer);
    Atomics.store(this.control, LENGTH, answer.byteLength);
    Atomics.store(this.control, STATE, state);
    Atomics.notify(this.control, STATE);
  }
}
