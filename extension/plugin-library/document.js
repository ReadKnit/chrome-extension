"use strict";


const WHITE_SPACE = /\p{White_Space}/u;
const ALPHANUMERIC = /[\p{Alphabetic}\p{N}]/u;
const CONTROL = /\p{Cc}/u;

const isWhitespace = (c) => WHITE_SPACE.test(c);

const isAlphanumeric = (c) => ALPHANUMERIC.test(c);

const isControl = (c) => CONTROL.test(c);

const trim = (text) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const trimStart = (text) => text.replace(/^\p{White_Space}+/u, "");
const trimEnd = (text) => text.replace(/\p{White_Space}+$/u, "");

const splitWhitespace = (text) => text.split(/\p{White_Space}+/u).filter((word) => word !== "");

function lines(text) {
  const ended = text.split("\n");
  const last = ended.pop();
  const all = ended.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  return last === "" ? all : [...all, last];
}

function encodeUtf8(text) {
  const bytes = [];
  for (const c of text) {
    const p = c.codePointAt(0);
    if (p < 0x80) {
      bytes.push(p);
    } else if (p < 0x800) {
      bytes.push(0xc0 | (p >> 6), 0x80 | (p & 0x3f));
    } else if (p < 0x10000) {
      bytes.push(0xe0 | (p >> 12), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
    } else {
      bytes.push(0xf0 | (p >> 18), 0x80 | ((p >> 12) & 0x3f), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
    }
  }
  return Uint8Array.from(bytes);
}

function decodeUtf8Lossy(bytes) {
  const between = (b, low, high) => b !== undefined && b >= low && b <= high;
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i];
    const [width, low, high] =
      lead < 0x80 ? [1, 0, 0]
      : lead >= 0xc2 && lead <= 0xdf ? [2, 0x80, 0xbf]
      : lead === 0xe0 ? [3, 0xa0, 0xbf]
      : lead === 0xed ? [3, 0x80, 0x9f]
      : lead >= 0xe1 && lead <= 0xef ? [3, 0x80, 0xbf]
      : lead === 0xf0 ? [4, 0x90, 0xbf]
      : lead >= 0xf1 && lead <= 0xf3 ? [4, 0x80, 0xbf]
      : lead === 0xf4 ? [4, 0x80, 0x8f]
      : [0, 0, 0];
    let end = i + 1;
    if (width > 1 && between(bytes[end], low, high)) {
      end += 1;
      while (end < i + width && between(bytes[end], 0x80, 0xbf)) {
        end += 1;
      }
    }
    if (width === 0 || end < i + width) {
      out += "\uFFFD";
    } else {
      let point = width === 1 ? lead : lead & (0xff >> (width + 1));
      for (let k = i + 1; k < end; k += 1) {
        point = (point << 6) | (bytes[k] & 0x3f);
      }
      out += String.fromCodePoint(point);
    }
    i = end;
  }
  return out;
}

function percentDecodeStr(text) {
  const bytes = encodeUtf8(text);
  const hex = (b) => (b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1);
  const out = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const [high, low] = bytes[i] === 0x25 ? [hex(bytes[i + 1]), hex(bytes[i + 2])] : [-1, -1];
    if (high >= 0 && low >= 0) {
      out.push(high * 16 + low);
      i += 2;
    } else {
      out.push(bytes[i]);
    }
  }
  return Uint8Array.from(out);
}

const encodeMinimal = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]);

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[n >> 18] + BASE64[(n >> 12) & 63];
    out += (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

function decodeBase64(text) {
  if (text.length % 4 !== 0) {
    return null;
  }
  const value = (c) => {
    const at = BASE64.indexOf(c);
    return c === undefined || at === -1 ? null : at;
  };
  const out = [];
  for (let i = 0; i < text.length; i += 4) {
    const [a, b] = [value(text[i]), value(text[i + 1])];
    if (a === null || b === null) {
      return null;
    }
    out.push(((a << 2) | (b >> 4)) & 0xff);
    const [c, d] = [text[i + 2], text[i + 3]];
    const last = i + 4 === text.length;
    if (last && c === "=" && d === "=") {
      continue;
    }
    const third = value(c);
    if (third === null) {
      return null;
    }
    out.push(((b << 4) | (third >> 2)) & 0xff);
    if (last && d === "=") {
      continue;
    }
    const fourth = value(d);
    if (fourth === null) {
      return null;
    }
    out.push(((third << 6) | fourth) & 0xff);
  }
  return Uint8Array.from(out);
}


const MIME_TYPES = { PNG: "image/png", JPEG: "image/jpeg", SVG: "image/svg+xml", GIF: "image/gif", WEBP: "image/webp" };

function sectionsInOrder(document) {
  const out = [];
  const collect = (sections) =>
    sections.forEach((section) => {
      out.push(section);
      collect(section.sections);
    });
  collect(document.sections);
  return out;
}

const missingPage = (document, section) =>
  document.missing.find((item) => item.kind === "page" && item.address === section.attribution.source);

function anchorId(raw) {
  const cleaned = [...trim(raw)].map((c) => (/^[A-Za-z0-9_.-]$/.test(c) ? c : "-")).join("");
  return cleaned === "" || /^[A-Za-z]/.test(cleaned) ? cleaned : `id-${cleaned}`;
}

function visitContent(content, visit) {
  for (const inline of content) {
    visit(inline);
    if (inline.type === "styled" || inline.type === "link") {
      visitContent(inline.content, visit);
    }
  }
}

function visitInlines(blocks, visit, visitBlock) {
  for (const block of blocks) {
    visitBlock?.(block);
    switch (block.type) {
      case "heading":
      case "paragraph":
        visitContent(block.content, visit);
        break;
      case "list":
        block.items.forEach((item) => visitInlines(item, visit, visitBlock));
        break;
      case "quote":
        visitInlines(block.blocks, visit, visitBlock);
        break;
      case "definitions":
        block.entries.forEach((entry) => (entry.type === "term" ? visitContent(entry.content, visit) : visitInlines(entry.blocks, visit, visitBlock)));
        break;
      case "table":
        visitContent(block.caption, visit);
        block.rows.forEach((row) => row.forEach((cell) => visitContent(cell.content, visit)));
        break;
    }
  }
}

function inlinesText(content, alt = true) {
  let out = "";
  let afterImage = false;
  const write = (content) => {
    for (const inline of content) {
      switch (inline.type) {
        case "text":
        case "code":
        case "math":
          if (inline.text !== "") {
            out += inline.text;
            afterImage = false;
          }
          break;
        case "image":
          if (alt && inline.alt !== "") {
            out += (afterImage ? " " : "") + inline.alt;
            afterImage = true;
          }
          break;
        case "styled":
        case "link":
          write(inline.content);
          break;
        case "line_break":
          out += "\n";
          afterImage = false;
          break;
      }
    }
  };
  write(content);
  return out;
}

function plainText(blocks, alt = true) {
  const inlines = (content) => inlinesText(content, alt);
  const text = (block) => {
    switch (block.type) {
      case "heading":
      case "paragraph":
        return inlines(block.content);
      case "list":
        return block.items.map((item) => plainText(item, alt)).join("\n");
      case "quote":
        return plainText(block.blocks, alt);
      case "code":
        return block.text;
      case "definitions":
        return block.entries.map((entry) => (entry.type === "term" ? inlines(entry.content) : plainText(entry.blocks, alt))).join("\n");
      case "table":
        return [inlines(block.caption), ...block.rows.map((row) => row.map((cell) => inlines(cell.content)).join("\t"))]
          .filter((line) => line !== "")
          .join("\n");
    }
    return "";
  };
  return blocks.map(text).filter((part) => part !== "").join("\n\n");
}

function pageKey(address) {
  try {
    const url = new URL(address);
    url.hash = "";
    return url.href;
  } catch {
    return address.split("#")[0];
  }
}

class Links {
  static forFiles(sections, files) {
    return new Links(sections, (order) => files[order - 1]);
  }

  constructor(source, fileOf) {
    this.files = new Map();
    const sections = Array.isArray(source) ? source : sectionsInOrder(source);
    sections.forEach((section, at) => {
      if (section.attribution.source !== "") {
        this.files.set(pageKey(section.attribution.source), { order: at + 1, file: fileOf(at + 1, section) });
      }
    });
  }

  target(href) {
    const found = this.files.get(pageKey(href));
    if (found === undefined) {
      return null;
    }
    const hash = href.indexOf("#");
    const id = anchorId(decodeUtf8Lossy(percentDecodeStr(hash === -1 ? "" : href.slice(hash + 1))));
    return { order: found.order, file: found.file, id: id === "" ? null : id };
  }

  localize(href, file) {
    const target = this.target(href);
    if (target === null) {
      return href;
    }
    if (target.id === null) {
      return target.file;
    }
    return target.file === file ? `#${target.id}` : `${target.file}#${target.id}`;
  }
}

const sectionLabel = (section, order) => (trim(section.title) === "" ? `Section ${order}` : section.title);

function linkedAnchors(sections, links) {
  const linked = sections.map(() => new Set());
  for (const section of sections) {
    visitInlines(section.blocks, (inline) => {
      if (inline.type !== "link") return;
      const target = links.target(inline.href);
      if (target?.id) linked[target.order - 1].add(target.id);
    });
  }
  return linked;
}

// HTML and TextPack combine chapters in one file. Keep each chapter's IDs distinct.
const singleFileAnchor = (order, id) => (id === "" ? id : `s${order}-${id}`);

function singleFileHref(sections) {
  const links = new Links(sections, () => "");
  return (href) => {
    const target = links.target(href);
    if (target === null) return href;
    const { order, id } = target;
    return id === null ? `#section-${order}` : `#${singleFileAnchor(order, id)}`;
  };
}

function singleFileBlocks(blocks, order, assets) {
  const copy = JSON.parse(JSON.stringify(blocks));
  const prefix = (id) => singleFileAnchor(order, id);
  visitInlines(copy, (inline) => {
    if (inline.type === "anchor") {
      inline.id = prefix(inline.id);
    } else if (inline.type === "image" && inline.source.type === "asset" && assets?.has(inline.source.path)) {
      inline.source.path = assets.get(inline.source.path);
    }
  }, (block) => {
    if (block.id != null) block.id = prefix(block.id);
    block.anchors = (block.anchors ?? []).map(prefix);
    if (block.type === "heading") block.level = Math.min(Math.max(block.level + 1, 3), 6);
  });
  return copy;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function published(section) {
  const stated = trim(section.attribution.published);
  if (stated === "") {
    return null;
  }
  const day = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(stated);
  const [year, month, ofMonth] = day === null ? [] : day.slice(1).map(Number);
  return month >= 1 && month <= 12 && ofMonth >= 1 && ofMonth <= 31
    ? { text: `${ofMonth} ${MONTHS[month - 1]} ${year}`, date: day[0] }
    : { text: stated, date: null };
}

function slug(title) {
  let slug = "";
  for (const c of title) {
    if (isAlphanumeric(c)) {
      slug += c.toLowerCase();
    } else if (slug !== "" && !slug.endsWith("-")) {
      slug += "-";
    }
    if ([...slug].length >= 60) {
      break;
    }
  }
  slug = slug.replace(/-+$/, "");
  return slug === "" ? "chapter" : slug;
}

function sourceHost(section) {
  try {
    return new URL(section.attribution.source).hostname || null;
  } catch {
    return null;
  }
}

function cleanStem(title, limit, extra) {
  let cleaned = "";
  let length = 0;
  for (const c of trim(title)) {
    const mapped = '/\\:*?"<>|'.includes(c) || extra.includes(c) ? "-" : isControl(c) ? " " : c;
    if (isWhitespace(mapped)) {
      if (cleaned === "" || cleaned.endsWith(" ")) continue;
      cleaned += " ";
    } else {
      cleaned += mapped;
    }
    length += 1;
    if (length === limit) break;
  }
  return cleaned;
}

function safeExportStem(title) {
  const cleaned = cleanStem(title, 80, "");
  return trim(trim(cleaned).replace(/^\.+|\.+$/g, "")) || "Book";
}

module.exports = {
  isWhitespace,
  isAlphanumeric,
  isControl,
  trim,
  trimStart,
  trimEnd,
  splitWhitespace,
  lines,
  encodeUtf8,
  decodeUtf8Lossy,
  percentDecodeStr,
  encodeMinimal,
  encodeBase64,
  decodeBase64,
  MIME_TYPES,
  sectionsInOrder,
  missingPage,
  anchorId,
  visitInlines,
  inlinesText,
  plainText,
  pageKey,
  Links,
  published,
  slug,
  sourceHost,
  cleanStem,
  safeExportStem,
  sectionLabel,
  linkedAnchors,
  singleFileHref,
  singleFileBlocks,
};
