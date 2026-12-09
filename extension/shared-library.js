// The library shared with ReadKnit on this computer. It is the library file
// that the Mac app and `rknit` work on, used instead of the one the
// extension stores in the browser. The browser runs `rknit browser-host`
// for the extension (native messaging, once `rknit share` has installed
// it). The requests that would go to the engine's own library go to the
// host instead: the documents, an outline, a search, a document, and
// storing what a fetch read. The pages are still read by the engine here.
// An export is still written by the plugins here, from the document that
// the host returns.
//
// The offscreen document has no native messaging, so the service worker
// owns the host's port and forwards each message (background.js). A browser
// transports JSON, and at most 1 MB per message from a host. A question or
// an answer is therefore sent as frames, `{id, data, more}`. `data` is the
// next bytes of the payload in base64, and `more` is false in the last
// frame. A payload consists of a head (JSON) and the images of the document
// it carries, which the head leaves empty. Its layout is the head's length,
// the head, then each image's length and bytes. Every length is four bytes,
// big-endian (rknit's CONTEXT.md, The browser's host).

/** The name of the port that the service worker forwards to the host. */
export const HOST_PORT = 'library-host';
/** The name by which a browser finds the host. */
export const HOST_NAME = 'org.readknit.library';

/** The number of payload bytes a frame carries. */
const FRAME_BYTES = 512 * 1024;

/** The command the user runs to install ReadKnit on the computer: `rknit`,
 * the program of the rknit crate, installed with Rust's cargo. */
export const INSTALL_COMMAND = 'cargo install rknit';

/** Returns the command that an assistant's MCP client runs to work on the
 * shared library, the file at `path`. The path is passed explicitly,
 * because the client may not find the same file by itself. */
export const assistantCommand = (path) => `rknit --library ${/^[\w@%+=:,./-]+$/.test(path) ? path : `"${path.replace(/(["\\$`])/g, '\\$1')}"`} mcp`;

/** Returns the command the user runs so that this browser finds the host. */
export const shareCommand = () => `rknit share --extension ${chrome.runtime.id}`;

function base64Of(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

const bytesOf = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** Returns the payload for `head` and `images`. */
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

/** Returns the head and the images of the payload whose frames carried `chunks`. */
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

/** Returns `document` in the form a head carries it: without its images' bytes. */
const bare = (document) => ({ ...document, assets: document.assets.map((asset) => ({ ...asset, data: [] })) });
const imagesOf = (document) => document.assets.map((asset) => asset.data);

/** The request that each library call sends to the host, given the call's
 * arguments. An export requests the document, and the engine exports it. */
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

/** The shared library. It is called the same way as the engine
 * (`Engine.call`). Library calls go to the host. All other calls go to
 * `engine`, which reads, discovers and exports as it does for the
 * browser's own library. */
export class SharedLibrary {
  constructor(engine) {
    this.engine = engine;
    /** The port to the host, while there is one */
    this.port = null;
    /** The unanswered questions, keyed by id, each with the frames of its answer received so far */
    this.asked = new Map();
    this.next = 1;
  }

  call(method, args = [], options = {}) {
    return Object.hasOwn(calls, method) ? calls[method](this, args, options) : this.engine.call(method, args, options);
  }

  /** Returns the port to the host, and opens it when there is none. The host
   * runs while the port is open. A host that has exited is started again
   * for the next question. */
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

  /** Handles the host having exited, for `reason`, as the browser reports
   * it. Every pending question fails with instructions for reaching the
   * host. */
  closed(reason) {
    this.port = null;
    const why = `ReadKnit on this computer can't be reached${reason ? ` (${reason.replace(/\.$/, '')})` : ''}. In a terminal, install it (“${INSTALL_COMMAND}”) when it is not, and run “${shareCommand()}”; then try again.`;
    for (const { reject } of this.asked.values()) {
      reject(Object.assign(new Error(why), { code: 'unspecified' }));
    }
    this.asked.clear();
  }

  /** Sends `head` with `images` to the host. Returns its answer: `{result, images}`. */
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

  /** Returns the path of the library file the host serves. */
  path() {
    return this.ask({ method: 'library' });
  }

  /** Returns document `id` with its images, in the form the engine's library returns it. */
  async document(id) {
    const { result, images } = await this.answer({ method: 'document', id });
    result.assets.forEach((asset, at) => { asset.data = images[at]; });
    return result;
  }
}
