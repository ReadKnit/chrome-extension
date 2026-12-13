// Generates deterministic book covers from title and publisher: a muted color
// plate, subtle spine shading on the left, serif title inside a thin border,
// and publisher at the bottom. Covers are rendered on demand rather than stored
// so the library thumbnail and exported EPUB cover always match. Library rows
// use a compact thumbnail showing the plate, spine, and the title's first letter.

const WIDTH = 800;
const HEIGHT = 1200;
/** Thumbnail width in pixels (rendered at high DPI for crisp scaling). */
const SMALL = 144;

/** Muted plate colors dark enough for crisp ivory text contrast. */
const PLATES = ['#3447d4', '#4f6b45', '#a6532c', '#46505e', '#6b3f6e', '#8a6a1c', '#2f6f73', '#8a2f45'];
const INK = '#fbf8f1';

const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif';
const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

/** Picks a deterministic plate color from `title` and `publisher`. */
function plateOf(title, publisher) {
  let hash = 0;
  for (const character of `${title}\n${publisher}`) {
    hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  }
  return PLATES[hash % PLATES.length];
}

/** Wraps `text` into lines no wider than `width`. */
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

/** Paints the background plate gradient and left spine edge; returns spine width. */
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

/** Draws the full-size cover: auto-sized title, horizontal rule, and publisher. */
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

/** Draws the compact thumbnail cover with the title's initial letter. */
function drawSmall(context, title, plate) {
  const height = SMALL * 1.5;
  const spine = drawPlate(context, SMALL, height, plate);
  context.fillStyle = INK;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `600 ${SMALL * 0.56}px ${SERIF}`;
  const [letter = ''] = title.trim();
  context.fillText(letter.toUpperCase(), (SMALL + spine) / 2, height * 0.5);
}

function canvasOf(width, height) {
  return Object.assign(document.createElement('canvas'), { width, height });
}

/** Generates the full-size PNG cover bytes for EPUB export. */
export async function coverPng(title, publisher) {
  const canvas = canvasOf(WIDTH, HEIGHT);
  draw(canvas.getContext('2d'), title, publisher, plateOf(title, publisher));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Generates a data URL for the compact library-row thumbnail. */
export function coverUrl(title, publisher) {
  const canvas = canvasOf(SMALL, SMALL * 1.5);
  drawSmall(canvas.getContext('2d'), title, plateOf(title, publisher));
  return canvas.toDataURL('image/png');
}
