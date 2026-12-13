// Main-thread bridge for an engine Web Worker. Dispatches engine method calls
// and fulfills synchronous callbacks from the worker (page/file downloads and
// sandboxed plugin renders) over `SharedArrayBuffer` (`control` + `data`),
// which requires the cross-origin isolation headers set in `manifest.json`.

/** `control` slot holding the worker's wait/completion state. */
export const STATE = 0;
/** `control` slot holding the response byte length in `data`. */
export const LENGTH = 1;
export const WAITING = 0;
const DONE = 1;
export const FAILED = 2;

/** Serializes plugin output (`[[path, data]]`, where `data` is a string,
 * `Uint8Array`, or nested `[[zipEntryPath, data]]`) into a length-prefixed
 * binary buffer: 4-byte JSON header length, UTF-8 JSON header, then 4-byte
 * length + raw bytes for each file in order. */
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

/** Decodes a buffer produced by `encodeWrites` back into
 * `[[path, Uint8Array | [[zipEntryPath, Uint8Array]]]]`. */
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

/** Maximum response payload supported across the shared buffer (1 GiB). */
const MAX_ANSWER = 1 << 30;

/** Web Worker wrapper for the WebAssembly engine. `call()` resolves with the
 * method result or rejects with an Error carrying a `code`.
 *
 * Calls that fetch resources accept a `loader` and optional `observer`:
 * - `page(url)` / `file(url)`: resolve to HTML text or file bytes; reject with
 *   an Error carrying `code` or HTTP `status` and optional `retryAfter` seconds.
 * - `willDownload(urls)`: hints upcoming URLs to prefetch in parallel.
 * - `hold(site, seconds)`: pauses or drops queued requests for a rate-limited origin.
 * - `courtesy`: crawler-courtesy flags for this call.
 *
 * Export calls also invoke `loader.render(plugin, document, assets)` to run a
 * plugin in the sandbox and return its written files. */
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

  /** Terminates the worker immediately and rejects all pending calls with
   * `reason`. A terminated worker cannot accept further calls. */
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

  /** Fulfills a synchronous callback from the worker (page fetch, file fetch,
   * or sandboxed plugin render) and wakes the worker via `Atomics.notify`. */
  async load(loader, { kind, url, plugin, document, assets }) {
    const asked = kind === 'render' ? `output from the ${plugin} plugin` : url;
    let answer;
    let state = DONE;
    try {
      if (!loader) {
        throw Object.assign(new Error(`No loader was provided to handle ${asked}`), { code: 'unspecified' });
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
        answer = new TextEncoder().encode(JSON.stringify({ message: `${asked} exceeds the maximum supported size`, code: 'unspecified' }));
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
