const WIDTH = 800;
const HEIGHT = 1200;

const PLATES = ['#3447d4', '#4f6b45', '#a6532c', '#46505e', '#6b3f6e', '#8a6a1c', '#2f6f73', '#8a2f45'];
const INK = '#fbf8f1';

const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif';
const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

function hashOf(text) {
  let hash = 0;
  for (const character of text) {
    hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  }
  return hash;
}

export function siteHue(site) {
  return hashOf(site) % 360;
}

function plateOf(title, publisher) {
  return PLATES[hashOf(`${title}\n${publisher}`) % PLATES.length];
}

function lines(context, text, width) {
  const result = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > width) {
      result.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) {
    result.push(line);
  }
  return result;
}

function drawPlate(context, width, height, plate) {
  context.fillStyle = plate;
  context.fillRect(0, 0, width, height);
  const shade = context.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.24)');
  context.fillStyle = shade;
  context.fillRect(0, 0, width, height);
  const spine = Math.round(width * 0.06);
  context.fillStyle = 'rgba(0, 0, 0, 0.24)';
  context.fillRect(0, 0, spine, height);
  context.fillStyle = 'rgba(255, 255, 255, 0.16)';
  context.fillRect(spine, 0, Math.max(1, Math.round(width * 0.006)), height);
  return spine;
}

function draw(context, title, publisher, plate) {
  const spine = drawPlate(context, WIDTH, HEIGHT, plate);
  const frame = { left: spine + 44, top: 48, right: WIDTH - 48, bottom: HEIGHT - 48 };
  context.strokeStyle = 'rgba(251, 248, 241, 0.5)';
  context.lineWidth = 2;
  context.strokeRect(frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top);

  const middle = (frame.left + frame.right) / 2;
  const textWidth = frame.right - frame.left - 96;
  context.fillStyle = INK;
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  let size = 112;
  let titleLines;
  do {
    size -= 8;
    context.font = `600 ${size}px ${SERIF}`;
    titleLines = lines(context, title, textWidth);
  } while ((titleLines.length * size * 1.18 > (frame.bottom - frame.top) * 0.5
    || titleLines.some((line) => context.measureText(line).width > textWidth)) && size > 40);
  const lineHeight = size * 1.18;
  const centre = frame.top + (frame.bottom - frame.top) * 0.4;
  titleLines.forEach((line, at) => {
    context.fillText(line, middle, centre + (at - (titleLines.length - 1) / 2) * lineHeight, textWidth);
  });
  const under = centre + (titleLines.length / 2) * lineHeight + 44;
  context.fillStyle = 'rgba(251, 248, 241, 0.7)';
  context.fillRect(middle - 48, under, 96, 3);

  context.font = `500 34px ${SANS}`;
  context.fillStyle = 'rgba(251, 248, 241, 0.85)';
  context.fillText(publisher, middle, frame.bottom - 64, textWidth);
}

function canvasOf(width, height) {
  return Object.assign(document.createElement('canvas'), { width, height });
}

// Store a small static PNG, never the site's original image or markup.
export async function faviconPng(address, iconUrl) {
  try {
    const url = new URL(iconUrl || '/favicon.ico', address);
    if (!['https:', 'http:', 'data:'].includes(url.protocol)) return null;
    const signal = AbortSignal.timeout(3000);
    const response = await fetch(url, { credentials: 'omit', signal });
    if (!response.ok || !response.body) return null;
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 512 * 1024) return null;
      parts.push(chunk);
    }
    const image = new Image(32, 32);
    const blob = new Blob(parts, { type: response.headers.get('content-type') || '' });
    const src = URL.createObjectURL(blob);
    try {
      await new Promise((resolve, reject) => {
        signal.throwIfAborted();
        signal.addEventListener('abort', reject, { once: true });
        image.onload = resolve;
        image.onerror = reject;
        image.src = src;
      });
      const canvas = canvasOf(32, 32);
      canvas.getContext('2d').drawImage(image, 0, 0, 32, 32);
      return canvas.toDataURL('image/png');
    } finally {
      URL.revokeObjectURL(src);
    }
  } catch {
    // A missing or unreadable icon must not prevent saving the book.
    return null;
  }
}

export function bookCover(title, publisher, width = WIDTH) {
  const canvas = canvasOf(width, width * HEIGHT / WIDTH);
  const context = canvas.getContext('2d');
  context.scale(width / WIDTH, width / WIDTH);
  draw(context, title, publisher, plateOf(title, publisher));
  return canvas;
}

export async function coverPng(title, publisher) {
  const canvas = bookCover(title, publisher);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
