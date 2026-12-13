// Native-messaging client for the shared local `rknit` library (the SQLite file
// shared with the Mac app and `rknit` CLI). When library sharing is enabled,
// Chrome launches `rknit browser-host` (registered via `rknit share`) and
// library operations (listing, outline, search, reading, storing) route to the
// host instead of the browser's OPFS database. Page fetching and plugin exports
// still execute inside the extension using documents returned by the host.
//
// Because offscreen documents cannot open native messaging ports directly, the
// service worker relays frames over an internal port (`background.js`). Native
// messaging limits host-to-browser messages to 1 MB of JSON, so each request
// and response is split into `{ id, data, more }` frames carrying base64 chunks
// of a binary payload: 4-byte big-endian JSON header length, UTF-8 JSON header
// (with empty asset byte arrays), followed by 4-byte length + raw bytes for
// each asset (matching `rknit/src/browser/wire.rs`).

/** Internal runtime port name forwarded to the native host by `background.js`. */
export const HOST_PORT = 'library-host';
/** Registered native messaging host name. */
export const HOST_NAME = 'org.readknit.library';

/** Maximum binary payload bytes carried per base64 frame. */
const FRAME_BYTES = 512 * 1024;

/** Terminal command to install the `rknit` CLI via Cargo. */
export const INSTALL_COMMAND = 'cargo install rknit';

/** Returns the MCP server command for an assistant client using the shared
 * library file at `path`. Passes `--library` explicitly so the assistant opens
 * the exact same database as Chrome. */
export const assistantCommand = (path) => `rknit --library ${/^[\w@%+=:,./-]+$/.test(path) ? path : `"${path.replace(/(["\\$`])/g, '\\$1')}"`} mcp`;

/** Returns the terminal command that registers this extension ID with `rknit`. */
export const shareCommand = () => `rknit share --extension ${chrome.runtime.id}`;

function base64Of(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

const bytesOf = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** Encodes a JSON header and binary asset buffers into a length-prefixed payload. */
function encodePayload(head, images) {
  const parts = [new TextEncoder().encode(JSON.stringify(head)), ...images];
  const out = new Uint8Array(parts.reduce((length, part) => length + 4 + part.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const part of parts) {
    view.setUint32(at, part.length);
    out.set(part, at + 4);
    at += 4 + part.length;
  }
  return out;
}

/** Decodes a reassembled frame payload into `{ head, images }`. */
function decodePayload(chunks) {
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  chunks.reduce((at, chunk) => (bytes.set(chunk, at), at + chunk.length), 0);
  const view = new DataView(bytes.buffer);
  const parts = [];
  for (let at = 0; at < bytes.length;) {
    const length = view.getUint32(at);
    parts.push(bytes.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  const [head, ...images] = parts;
  return { head: JSON.parse(new TextDecoder().decode(head)), images };
}

/** Returns a shallow copy of `document` with asset byte arrays stripped for the JSON header. */
const bare = (document) => ({ ...document, assets: document.assets.map((asset) => ({ ...asset, data: [] })) });
const imagesOf = (document) => document.assets.map((asset) => asset.data);

/** Maps `Engine.call` library methods to native-host RPCs. Export calls fetch
 * the document from the host and render it locally in the extension engine. */
const calls = {
  documents: (library) => library.ask({ method: 'documents' }),
  outline: (library, [id]) => library.ask({ method: 'outline', id }),
  search: (library, [query, limit]) => library.ask({ method: 'search', query, limit }),
  updateDetails: (library, [id, details]) => library.ask({ method: 'updateDetails', id, details }),
  deleteDocument: (library, [id]) => library.ask({ method: 'deleteDocument', id }),
  document: (library, [id]) => library.document(id),
  store: (library, [document, { replacing, details, source }]) => library.ask(
    { method: 'store', document: bare(document), replacing, details, source }, imagesOf(document)),
  storeMissingRead: (library, [id, document]) => library.ask({ method: 'storeMissingRead', id, document: bare(document) }, imagesOf(document)),
  exportPlugin: async (library, [id, ...rest], options) => library.engine.call('exportPluginOf', [await library.document(id), ...rest], options),
  exportPlugins: async (library, [id, ...rest], options) => library.engine.call('exportPluginsOf', [await library.document(id), ...rest], options),
};

/** Shared local library adapter implementing the same `call()` interface as
 * `Engine`. Library calls route to the native host; fetching, discovery, and
 * plugin exports delegate to `engine`. */
export class SharedLibrary {
  constructor(engine) {
    this.engine = engine;
    /** Active runtime port relayed to the native host, if connected. */
    this.port = null;
    /** In-flight requests keyed by ID, accumulating response frame chunks. */
    this.asked = new Map();
    this.next = 1;
  }

  call(method, args = [], options = {}) {
    return Object.hasOwn(calls, method) ? calls[method](this, args, options) : this.engine.call(method, args, options);
  }

  /** Returns the active relay port, reconnecting (and restarting the host) if closed. */
  connected() {
    if (!this.port) {
      this.port = chrome.runtime.connect({ name: HOST_PORT });
      this.port.onMessage.addListener((message) => this.received(message));
      this.port.onDisconnect.addListener(() => this.closed(''));
    }
    return this.port;
  }

  received({ frame, closed }) {
    if (closed !== undefined) {
      this.closed(closed);
      return;
    }
    const question = this.asked.get(frame.id);
    if (!question) {
      return;
    }
    question.chunks.push(bytesOf(frame.data));
    if (frame.more) {
      return;
    }
    this.asked.delete(frame.id);
    const { head, images } = decodePayload(question.chunks);
    if (head.error) {
      question.reject(Object.assign(new Error(head.error.message), { code: head.error.code }));
    } else {
      question.resolve({ result: head.result, images });
    }
  }

  /** Handles host disconnect by rejecting all pending requests with setup instructions. */
  closed(reason) {
    this.port = null;
    const why = `Couldn't connect to ReadKnit on this computer${reason ? ` (${reason.replace(/\.$/, '')})` : ''}. In a terminal, install rknit (“${INSTALL_COMMAND}”) if needed, run “${shareCommand()}”, and try again.`;
    for (const { reject } of this.asked.values()) {
      reject(Object.assign(new Error(why), { code: 'unspecified' }));
    }
    this.asked.clear();
  }

  /** Sends a framed RPC request (`head` + binary `images`) and resolves with `{ result, images }`. */
  answer(head, images = []) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.asked.set(id, { resolve, reject, chunks: [] });
      const port = this.connected();
      const payload = encodePayload(head, images);
      for (let at = 0; at < payload.length; at += FRAME_BYTES) {
        port.postMessage({ id, data: base64Of(payload.subarray(at, at + FRAME_BYTES)), more: at + FRAME_BYTES < payload.length });
      }
    });
  }

  async ask(head, images) {
    return (await this.answer(head, images)).result;
  }

  /** Returns the filesystem path of the shared SQLite library file. */
  path() {
    return this.ask({ method: 'library' });
  }

  /** Fetches document `id` with its binary assets reattached. */
  async document(id) {
    const { result, images } = await this.answer({ method: 'document', id });
    result.assets.forEach((asset, at) => { asset.data = images[at]; });
    return result;
  }
}
