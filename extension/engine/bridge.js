const STATE = 0;
const LENGTH = 1;
const WAITING = 0;
const DONE = 1;
const FAILED = 2;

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

const MAX_ANSWER = 1 << 30;

// A page can wait on a retry delay, the network and then a scripted render.
const LOAD_TIMEOUT = 180_000;
const TIMED_OUT = 'Engine loader timed out';

// Owned by the worker. Retire the entire buffer on timeout so even a reply
// already being copied by the other thread cannot affect the next request.
export class Mailbox {
  ask(send, call, question, timeout = LOAD_TIMEOUT) {
    if (call === this.expired) throw new Error(TIMED_OUT);
    const control = new Int32Array(new SharedArrayBuffer(8));
    this.data ??= new SharedArrayBuffer(1 << 20, { maxByteLength: MAX_ANSWER });
    send({ type: 'load', call, control, data: this.data, ...question });
    if (Atomics.wait(control, STATE, WAITING, timeout) === 'timed-out') {
      this.expired = call;
      this.data = null;
      send({ type: 'expired', call });
      throw new Error(TIMED_OUT);
    }
    const bytes = new Uint8Array(this.data, 0, control[LENGTH]).slice();
    if (control[STATE] === FAILED) {
      const failure = JSON.parse(new TextDecoder().decode(bytes));
      throw Object.assign(new Error(failure.message), failure);
    }
    return bytes;
  }
}

export class Engine {
  constructor() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.calls = new Map();
    this.next = 1;
    this.worker.onerror = (event) => this.stop(event.message || 'Engine worker failed');
    this.worker.onmessage = ({ data: message }) => this.received(message);
  }

  stop(reason) {
    this.stopped = reason;
    this.worker.terminate();
    for (const { reject, loader } of this.calls.values()) {
      loader?.abort?.();
      reject(Object.assign(new Error(reason), { code: 'unspecified' }));
    }
    this.calls.clear();
  }

  call(method, args = [], { loader, observer } = {}) {
    if (this.stopped !== undefined) return Promise.reject(new Error(this.stopped));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject, loader, observer });
      try {
        this.worker.postMessage({ id, method, args, courtesy: loader?.courtesy });
      } catch (error) {
        this.calls.delete(id);
        reject(error);
      }
    });
  }

  received(message) {
    const id = message.id ?? message.call;
    const call = this.calls.get(id);
    if (!call) return;
    switch (message.type) {
      case 'result':
        this.calls.delete(id);
        if (message.error) {
          call.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        } else {
          call.resolve(message.result);
        }
        break;
      case 'load':
        this.load(call, message);
        break;
      case 'expired':
        this.calls.delete(id);
        call.loader?.abort?.();
        call.reject(new Error(TIMED_OUT));
        break;
      case 'progress':
        call.observer?.(message);
        break;
      case 'willDownload':
        call.loader?.willDownload?.(message.urls);
        break;
      case 'hold':
        call.loader?.hold?.(message.site, message.seconds);
        break;
    }
  }

  async load(call, message) {
    const { loader } = call;
    const { kind, url, plugin, document, assets } = message;
    const asked = kind === 'render' ? `output from the ${plugin} plugin` : url;
    let answer;
    try {
      if (!loader) {
        throw Object.assign(new Error(`No loader was provided to handle ${asked}`), { code: 'unspecified' });
      }
      if (kind === 'page') {
        answer = new TextEncoder().encode(JSON.stringify(await loader.page(url)));
      } else if (kind === 'file') {
        answer = await loader.file(url);
      } else {
        answer = encodeWrites(await loader.render(plugin, document, assets));
      }
      if (answer.byteLength > MAX_ANSWER) throw new Error(asked + ' exceeds the maximum supported size');
      this.reply(message, DONE, answer);
    } catch (error) {
      this.reply(message, FAILED, new TextEncoder().encode(JSON.stringify({
        message: error?.message ?? String(error), code: error?.code, status: error?.status, retryAfter: error?.retryAfter,
      })));
    }
  }

  reply(message, state, answer) {
    // The worker blocks on one load at a time. Timeout and stop retire the call.
    if (!this.calls.has(message.call)) return;
    const { control, data } = message;
    if (answer.byteLength > data.byteLength) data.grow(answer.byteLength);
    new Uint8Array(data).set(answer);
    Atomics.store(control, LENGTH, answer.byteLength);
    Atomics.store(control, STATE, state);
    Atomics.notify(control, STATE);
  }
}
