// Uncompressed ZIP writer used when bundling multiple books into one download.
// The engine zips multi-file output for a single book, but batch multi-book
// exports are assembled here without re-compressing already-archived files.

/** Standard ZIP CRC-32 lookup table. */
const CRC = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crcOf(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = CRC[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** Deduplicates `name` against `taken` by appending ` (2)`, ` (3)`, etc.
 * before the extension, then records the chosen name in `taken`. */
function named(name, taken) {
  const dot = name.lastIndexOf('.');
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let free = name;
  for (let copy = 2; taken.has(free); copy += 1) {
    free = `${stem} (${copy})${ending}`;
  }
  taken.add(free);
  return free;
}

/** Encodes `[byteWidth, value]` header fields as little-endian bytes. */
function fields(...values) {
  const bytes = new Uint8Array(values.reduce((length, [size]) => length + size, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [size, value] of values) {
    if (size === 2) {
      view.setUint16(at, value, true);
    } else {
      view.setUint32(at, value, true);
    }
    at += size;
  }
  return bytes;
}

/** Bundles `[name, bytes]` pairs into an uncompressed UTF-8 ZIP archive,
 * deduplicating conflicting filenames with numeric suffixes. */
export function zipOf(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const taken = new Set();
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, data] of files) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const path = new TextEncoder().encode(named(name, taken));
    // Version 2.0, UTF-8 flag, STORE method, DOS time/date, CRC-32, sizes, filename length, extra length.
    const about = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crcOf(bytes)], [4, bytes.length], [4, bytes.length], [2, path.length], [2, 0]];
    parts.push(fields([4, 0x04034b50], ...about), path, bytes);
    directory.push(fields([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), path);
    offset += 30 + path.length + bytes.length;
  }
  const directorySize = directory.reduce((length, part) => length + part.length, 0);
  const end = fields([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, directorySize], [4, offset], [2, 0]);
  const zip = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const part of [...parts, ...directory, end]) {
    zip.set(part, at);
    at += part.length;
  }
  return zip;
}
