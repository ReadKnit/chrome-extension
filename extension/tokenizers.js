// The tokenizers that a plugin's tokenizer option can be set to
// (plugin-manifest.js). Embedding Chunks are counted with them. They are
// cached in OPFS.
//
// Vocabulary files (`.tiktoken` and HuggingFace `tokenizer.json`) are never
// bundled in the extension. They are downloaded on demand, or imported from
// a local file. Before a file is saved, it is validated by the chunks
// plugin that the extension ships, which is the plugin that counts with it
// (`TokenizerStore`'s `check`). The files are stored in the extension's
// Origin Private File System (`tokenizers/`, next to the SQLite `sahpool`
// directory). The extension defines which tokenizers exist and where each
// is downloaded from (`PRESETS`, `resolveSpec`).

/** The code of the error thrown when a tokenizer could not be downloaded.
 * The approximate count is offered instead. */
export const NOT_DOWNLOADED = 'tokenizer_not_downloaded';
export const OPFS_DIR = 'tokenizers';
const INDEX_FILE = 'index.json';
const DOWNLOAD_TIMEOUT = 60_000;

const OPENAI_HOST = 'openaipublic.blob.core.windows.net';
const HF_HOST = 'huggingface.co';
const JSDELIVR_HOST = 'cdn.jsdelivr.net';

/** CORS-enabled primary and fallback mirrors for OpenAI `.tiktoken`
 * encodings. `openaipublic.blob.core.windows.net` omits CORS/CORP headers
 * and fails on many networks and on COEP-isolated pages. HuggingFace and
 * jsDelivr serve the exact `.tiktoken` files with
 * `Access-Control-Allow-Origin: *`. */
const TIKTOKEN_MIRRORS = {
  cl100k_base: [
    `https://${HF_HOST}/microsoft/Phi-3-small-8k-instruct/resolve/main/cl100k_base.tiktoken`,
    `https://${JSDELIVR_HOST}/npm/gpt-tokenizer@3.0.1/data/cl100k_base.tiktoken`,
    `https://${OPENAI_HOST}/encodings/cl100k_base.tiktoken`,
  ],
  o200k_base: [
    `https://${HF_HOST}/baseten/o200k-base-tiktoken/resolve/main/o200k_base.tiktoken`,
    `https://${JSDELIVR_HOST}/npm/gpt-tokenizer@3.0.1/data/o200k_base.tiktoken`,
    `https://${OPENAI_HOST}/encodings/o200k_base.tiktoken`,
  ],
};

function candidateUrlsFor(resolved) {
  const urls = [];
  const push = (u) => {
    if (u && !urls.includes(u)) urls.push(u);
  };
  // Always prefer CORS-enabled mirrors over `openaipublic.blob.core.windows.net`,
  // even when the user gave a URL on that host.
  const mirrors = TIKTOKEN_MIRRORS[resolved.name] ?? [];
  for (const m of mirrors) {
    if (!m.includes(OPENAI_HOST)) push(m);
  }
  push(resolved.url);
  for (const m of mirrors) push(m);
  return urls;
}

/** The tokenizers Settings offers, with the estimate first. */
const PRESETS = [
  {
    id: 'heuristic',
    label: 'Approximate (Unicode words & code, no download)',
    models: ['Any embedding model (offline estimate)'],
    format: null,
    download_url: '',
    size_bytes: 0,
  },
  {
    id: 'cl100k_base',
    label: 'OpenAI Embeddings (cl100k_base)',
    models: ['text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002'],
    format: 'tiktoken',
    download_url: TIKTOKEN_MIRRORS.cl100k_base[0],
    size_bytes: 1_681_126,
  },
  {
    id: 'o200k_base',
    label: 'OpenAI o200k_base',
    models: ['gpt-4o', 'o1', 'o3'],
    format: 'tiktoken',
    download_url: TIKTOKEN_MIRRORS.o200k_base[0],
    size_bytes: 3_613_922,
  },
  {
    id: 'voyage-3',
    label: 'Voyage 3 Embeddings',
    models: ['voyage-3', 'voyage-3-lite', 'voyage-code-3'],
    format: 'hugging_face_json',
    download_url: `https://${HF_HOST}/voyageai/voyage-3/resolve/main/tokenizer.json`,
    size_bytes: 7_028_015,
  },
  {
    id: 'bge-small-en-v1.5',
    label: 'BAAI BGE English v1.5 (WordPiece)',
    models: ['BAAI/bge-small-en-v1.5', 'BAAI/bge-base-en-v1.5', 'BAAI/bge-large-en-v1.5'],
    format: 'hugging_face_json',
    download_url: `https://${HF_HOST}/BAAI/bge-small-en-v1.5/resolve/main/tokenizer.json`,
    size_bytes: 711_396,
  },
  {
    id: 'bge-m3',
    label: 'BAAI BGE-M3 Multilingual (Unigram)',
    models: ['BAAI/bge-m3', 'intfloat/multilingual-e5-large'],
    format: 'hugging_face_json',
    download_url: `https://${HF_HOST}/BAAI/bge-m3/resolve/main/tokenizer.json`,
    size_bytes: 17_098_271,
  },
  {
    id: 'nomic-embed-text-v1.5',
    label: 'Nomic Embed Text v1.5',
    models: ['nomic-ai/nomic-embed-text-v1.5', 'sentence-transformers/all-MiniLM-L6-v2'],
    format: 'hugging_face_json',
    download_url: `https://${HF_HOST}/nomic-ai/nomic-embed-text-v1.5/resolve/main/tokenizer.json`,
    size_bytes: 711_396,
  },
  {
    id: 'qwen3-embedding',
    label: 'Qwen3 Embedding',
    models: ['Qwen/Qwen3-Embedding-0.6B', 'Qwen/Qwen3-Embedding-4B', 'Qwen/Qwen3-Embedding-8B'],
    format: 'hugging_face_json',
    download_url: `https://${HF_HOST}/Qwen/Qwen3-Embedding-0.6B/resolve/main/tokenizer.json`,
    size_bytes: 11_422_654,
  },
];

function safeCacheName(name, format) {
  const clean = String(name).replace(/[^A-Za-z0-9._-]/g, '_') || 'custom';
  const ext = format === 'tiktoken' ? 'tiktoken' : format === 'hugging_face_json' ? 'json' : 'tok';
  return `${clean}.${ext}`;
}

function detectFormatFromBytes(bytes, hint = '') {
  const lower = hint.split('?')[0].toLowerCase();
  if (lower.endsWith('.tiktoken')) return 'tiktoken';
  if (lower.endsWith('.json')) return 'hugging_face_json';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b ? 'hugging_face_json' : 'tiktoken';
  }
  return 'tiktoken';
}

/** Returns the name of a tokenizer downloaded from `url`: a HuggingFace
 * model's `org/model`, the folder of a `tokenizer.json`, or otherwise the
 * file's name. */
function nameOfUrl(url) {
  const path = url.split(/[?#]/)[0];
  const segments = (path.split('://')[1] ?? path).split('/').slice(1).filter(Boolean);
  const stem = (segment) => segment.replace(/(\.tiktoken)+$/, '').replace(/(\.json)+$/, '');
  if (segments[2] === 'resolve' && path.includes(HF_HOST) && path.endsWith('/tokenizer.json')) {
    return `${segments[0]}/${segments[1]}`;
  }
  if (segments.length >= 2 && stem(segments.at(-1)) === 'tokenizer') {
    return segments.at(-2);
  }
  return segments.length ? stem(segments.at(-1)) : 'custom';
}

/** Returns the 64-bit FNV-1a digest of the UTF-8 bytes of `text`, in hex. */
function fnv1aHex(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Resolves `spec` to a tokenizer. `spec` is a preset's id, a HuggingFace
 * `org/model`, or a URL. Returns either the estimate (`heuristic`) or a
 * downloaded tokenizer (`remote`) with its name, format, URL, and the file
 * it is cached in. */
function resolveSpec(spec) {
  const trimmed = String(spec ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'heuristic') {
    return { kind: 'heuristic' };
  }
  const preset = PRESETS.find((p) => p.id === trimmed);
  if (preset) {
    if (!preset.format) return { kind: 'heuristic' };
    return {
      kind: 'remote',
      name: preset.id,
      format: preset.format,
      url: preset.download_url,
      cache_file: safeCacheName(preset.id, preset.format),
    };
  }
  if (/^https?:\/\//.test(trimmed)) {
    const cleanPath = trimmed.split('?')[0].toLowerCase();
    const format = cleanPath.endsWith('.tiktoken') ? 'tiktoken' : cleanPath.endsWith('.json') ? 'hugging_face_json' : null;
    const name = nameOfUrl(trimmed);
    // Two URLs may share a name (every HuggingFace file is a
    // `tokenizer.json`), but never a cache file.
    return {
      kind: 'remote',
      name,
      format,
      url: trimmed,
      cache_file: safeCacheName(`${name}-${fnv1aHex(trimmed).slice(0, 8)}`, format),
    };
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) && !trimmed.startsWith('.')) {
    return {
      kind: 'remote',
      name: trimmed,
      format: 'hugging_face_json',
      url: `https://${HF_HOST}/${trimmed}/resolve/main/tokenizer.json`,
      cache_file: safeCacheName(trimmed, 'hugging_face_json'),
    };
  }
  throw new Error(`Unknown tokenizer "${trimmed}": pick a preset, enter a HuggingFace org/model slug or URL, or import a file.`);
}

async function opfsTokenizersDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create: true });
}

/** Returns the size of the file `filename` in bytes, or null when it does
 * not exist. */
async function opfsSize(dir, filename) {
  try {
    return (await (await dir.getFileHandle(filename)).getFile()).size;
  } catch {
    return null;
  }
}

async function readOpfsBytes(dir, filename) {
  try {
    const handle = await dir.getFileHandle(filename);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function writeOpfsBytes(dir, filename, bytes) {
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

async function removeOpfsFile(dir, filename) {
  try {
    await dir.removeEntry(filename);
  } catch {
    // Already absent
  }
}

async function readIndex(dir) {
  const raw = await readOpfsBytes(dir, INDEX_FILE);
  if (!raw) return {};
  try {
    return JSON.parse(new TextDecoder().decode(raw)) ?? {};
  } catch {
    return {};
  }
}

async function writeIndex(dir, index) {
  const bytes = new TextEncoder().encode(JSON.stringify(index));
  await writeOpfsBytes(dir, INDEX_FILE, bytes);
}

/** Manages OPFS-cached runtime tokenizers in the offscreen document.
 * `check(tokenizer)` (`{name, format, bytes}`) throws the reason a
 * tokenizer cannot be used for counting, before it is stored. */
export class TokenizerStore {
  constructor(check) {
    this.check = check;
  }

  /** Lists the curated presets and any custom downloaded or imported
   * tokenizers in OPFS, each marked with `cached` and `cached_bytes`. */
  async list() {
    const dir = await opfsTokenizersDir();
    const index = await readIndex(dir);
    const listed = [];
    const seenIds = new Set();

    for (const preset of PRESETS) {
      seenIds.add(preset.id);
      if (!preset.format) {
        listed.push({ ...preset, cached: true, builtin: true, custom: false });
        continue;
      }
      const cacheFile = index[preset.id]?.cache_file ?? safeCacheName(preset.id, preset.format);
      const size = await opfsSize(dir, cacheFile);
      listed.push({
        ...preset,
        cache_file: cacheFile,
        cached: size !== null,
        cached_bytes: size ?? 0,
        builtin: false,
        custom: false,
      });
    }

    for (const [id, entry] of Object.entries(index)) {
      if (seenIds.has(id) || !entry?.cache_file) continue;
      const size = await opfsSize(dir, entry.cache_file);
      if (size === null) continue;
      listed.push({
        id,
        label: entry.label || id,
        models: entry.models ?? ['Custom tokenizer'],
        format: entry.format ?? null,
        download_url: entry.source_url ?? '',
        size_bytes: size,
        cache_file: entry.cache_file,
        cached: true,
        cached_bytes: size,
        builtin: false,
        custom: true,
      });
    }
    return listed;
  }

  /** Ensures that `spec` is downloaded and cached in OPFS. Returns
   * `{ name, format, bytes }`, or `null` for the built-in `heuristic`
   * tokenizer, which needs no download. */
  async ensure(spec) {
    const trimmed = String(spec ?? '').trim();
    if (!trimmed || trimmed.toLowerCase() === 'heuristic') {
      return null;
    }

    const dir = await opfsTokenizersDir();
    const index = await readIndex(dir);

    if (index[trimmed]?.cache_file) {
      const cached = await readOpfsBytes(dir, index[trimmed].cache_file);
      if (cached) {
        return {
          name: index[trimmed].name || trimmed,
          format: index[trimmed].format ?? undefined,
          bytes: cached,
        };
      }
    }

    const resolved = resolveSpec(trimmed);
    if (resolved.kind === 'heuristic') {
      return null;
    }

    const existing = await readOpfsBytes(dir, resolved.cache_file);
    if (existing) {
      const format = resolved.format ?? detectFormatFromBytes(existing, resolved.url);
      return { name: resolved.name, format, bytes: existing };
    }

    const urls = candidateUrlsFor(resolved);
    let bytes = null;
    let format = resolved.format ?? null;
    let usedUrl = resolved.url;
    let lastError = null;

    for (const url of urls) {
      let response;
      try {
        response = await fetch(url, {
          credentials: 'omit',
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT),
        });
      } catch (error) {
        lastError = Object.assign(
          new Error(`Could not download tokenizer "${trimmed}" (${error.message}). Check your connection or use Approximate.`),
          { code: NOT_DOWNLOADED },
        );
        continue;
      }
      if (!response.ok) {
        lastError = Object.assign(
          new Error(`Could not download tokenizer "${trimmed}" (HTTP ${response.status} from ${url}).`),
          { code: NOT_DOWNLOADED },
        );
        continue;
      }
      const candidateBytes = new Uint8Array(await response.arrayBuffer());
      if (!candidateBytes.byteLength) {
        lastError = new Error(`Downloaded tokenizer "${trimmed}" from ${url} was empty.`);
        continue;
      }
      const candidateFormat = resolved.format ?? detectFormatFromBytes(candidateBytes, url);
      try {
        await this.check({ name: resolved.name, format: candidateFormat, bytes: candidateBytes });
      } catch (error) {
        lastError = error;
        continue;
      }
      bytes = candidateBytes;
      format = candidateFormat;
      usedUrl = url;
      break;
    }

    if (!bytes) {
      throw lastError ?? new Error(`Could not download tokenizer "${trimmed}".`);
    }

    await writeOpfsBytes(dir, resolved.cache_file, bytes);
    index[trimmed] = {
      id: trimmed,
      name: resolved.name,
      label: resolved.name,
      format,
      cache_file: resolved.cache_file,
      size_bytes: bytes.byteLength,
      source_url: usedUrl,
    };
    await writeIndex(dir, index);

    return { name: resolved.name, format, bytes };
  }

  /** Imports a user-picked `.tiktoken` or `tokenizer.json` file's UTF-8 text into OPFS. */
  async importText({ filename, text }) {
    const rawName = String(filename || 'custom').replace(/\.(tiktoken|json)$/i, '').trim() || 'custom';
    const id = `local:${rawName}`;
    const bytes = new TextEncoder().encode(String(text ?? ''));
    if (!bytes.byteLength) {
      throw new Error('The selected tokenizer file is empty.');
    }
    const format = detectFormatFromBytes(bytes, filename);
    await this.check({ name: rawName, format, bytes });

    const dir = await opfsTokenizersDir();
    const cacheFile = safeCacheName(`local_${rawName}`, format);
    await writeOpfsBytes(dir, cacheFile, bytes);

    const index = await readIndex(dir);
    index[id] = {
      id,
      name: rawName,
      label: `${rawName} (imported file)`,
      models: [filename],
      format,
      cache_file: cacheFile,
      size_bytes: bytes.byteLength,
      source_url: '',
    };
    await writeIndex(dir, index);

    return { id, label: index[id].label, format, size_bytes: bytes.byteLength, cached: true };
  }

  /** Removes a cached tokenizer from OPFS. */
  async remove(id) {
    if (!id || id === 'heuristic') return;
    const dir = await opfsTokenizersDir();
    const index = await readIndex(dir);
    const preset = PRESETS.find((p) => p.id === id);
    const cacheFile = index[id]?.cache_file ?? (preset?.format ? safeCacheName(preset.id, preset.format) : null);
    if (cacheFile) {
      await removeOpfsFile(dir, cacheFile);
    }
    if (id in index) {
      delete index[id];
      await writeIndex(dir, index);
    }
  }
}
