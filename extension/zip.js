import { exportStep } from './export-job.js';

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

export function zipWriter(output) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const taken = new Set();
  const directory = [];
  let offset = 0;
  async function add(name, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const path = new TextEncoder().encode(named(name, taken));
    const about = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crcOf(bytes)], [4, bytes.length], [4, bytes.length], [2, path.length], [2, 0]];
    if (offset + 30 + path.length + bytes.length > 0xffffffff || path.length > 0xffff || taken.size > 0xffff) {
      throw new Error('ZIP limit exceeded. Export fewer books at a time.');
    }
    await output.write(fields([4, 0x04034b50], ...about));
    await output.write(path);
    await output.write(bytes);
    directory.push(fields([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), path);
    offset += 30 + path.length + bytes.length;
  }
  async function finish() {
    const size = directory.reduce((length, part) => length + part.length, 0);
    if (offset + size > 0xffffffff) throw new Error('ZIP limit exceeded. Export fewer books at a time.');
    for (const part of directory) await output.write(part);
    await output.write(fields([4, 0x06054b50], [2, 0], [2, 0], [2, taken.size], [2, taken.size], [4, size], [4, offset], [2, 0]));
  }
  return { add, finish };
}

// Keep the backing file until the downloads API reports a terminal state.
export async function saveArchive(root, render, save, signal) {
  const name = 'export-' + crypto.randomUUID() + '.zip';
  const file = await exportStep(signal, 'creating the archive', () => root.getFileHandle(name, { create: true }));
  try {
    const output = await exportStep(signal, 'opening the archive', () => file.createWritable());
    try {
      const writer = zipWriter(output);
      await render(writer.add);
      await exportStep(signal, 'finishing the archive', () => writer.finish());
      await exportStep(signal, 'closing the archive', () => output.close());
    } catch (error) {
      await exportStep(null, 'aborting the archive', () => output.abort(), 10_000).catch(() => {});
      throw error;
    }
    return await save(await exportStep(signal, 'reading the archive', () => file.getFile()));
  } finally {
    // A cleanup error must not turn a completed download into a failed export.
    await exportStep(null, 'removing the temporary archive', () => root.removeEntry(name), 10_000)
      .catch(error => console.warn('Could not remove temporary archive', error));
  }
}
