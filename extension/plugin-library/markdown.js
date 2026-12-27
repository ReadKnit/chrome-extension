"use strict";

const { encodeMinimal, isAlphanumeric, lines, splitWhitespace, trim, trimEnd } = require("readknit/document");

const LINE_BREAK = "\uE000";

const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;
const ORDERED_MARKER = /^([0-9]+)([.)])(\p{White_Space}|$)/u;
const RULE_LIKE = /^(=+|-+)\p{White_Space}*$/u;

const STYLE_MARKERS = {
  strong: ["**", "**"],
  emphasis: ["*", "*"],
  strikethrough: ["~~", "~~"],
  superscript: ["<sup>", "</sup>"],
  subscript: ["<sub>", "</sub>"],
  keyboard: ["<kbd>", "</kbd>"],
};

function escapeText(text) {
  const chars = [...text];
  let out = "";
  chars.forEach((c, i) => {
    if ("\\`*[]<".includes(c)) {
      out += `\\${c}`;
    } else if (c === "_") {
      const insideWord = i > 0 && isAlphanumeric(chars[i - 1]) && i + 1 < chars.length && isAlphanumeric(chars[i + 1]);
      out += insideWord ? "_" : "\\_";
    } else {
      out += c;
    }
  });
  return out.replace(ENTITY, "&amp;$1;");
}

const linkDestination = (url) =>
  trim(url).replaceAll(" ", "%20").replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("<", "%3C").replaceAll(">", "%3E");

const inlineLines = (raw) => raw.split(LINE_BREAK).map(trim);

function escapeLineStart(line) {
  if (line.startsWith("#") || line.startsWith(">") || RULE_LIKE.test(line)) {
    return `\\${line}`;
  }
  if (line.startsWith("- ") || line.startsWith("+ ") || line === "-" || line === "+") {
    return `\\${line}`;
  }
  const found = ORDERED_MARKER.exec(line);
  if (found !== null) {
    const digits = found[1].length;
    return `${line.slice(0, digits)}\\${line.slice(digits)}`;
  }
  return line;
}

const indentContinuationLines = (text, indent) =>
  lines(text)
    .map((line, i) => (i === 0 || line === "" ? line : indent + line))
    .join("\n");

function codeSpan(raw, out) {
  const text = raw.replace(/[\n\r]/g, " ");
  if (out.endsWith("`")) {
    return `<code>${encodeMinimal(text)}</code>`;
  }
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

class Markdown {
  constructor({ href, linkedAnchors, math }) {
    this.math = math;
    this.href = href;
    this.linkedAnchors = linkedAnchors;
  }

  blocks(blocks) {
    return this.written(blocks)
      .map((written) => written.text)
      .join("\n\n");
  }

  anchors(anchors) {
    return anchors
      .filter((id) => this.linkedAnchors.has(id))
      .map((id) => `<a id="${id}"></a>`)
      .join("");
  }

  written(blocks) {
    return blocks.flatMap((block) => this.block(block));
  }

  block(block) {
    const out = [];
    const text = (text) => ({ isList: false, isText: true, text });
    const markup = (text) => ({ isList: false, isText: false, text });
    const before = this.anchors(block.anchors ?? []);
    if (before !== "") {
      out.push(text(before));
    }
    const anchor = this.anchors(block.id == null ? [] : [block.id]);
    const own = [];
    const push = (written) => {
      if (written.text !== "") {
        own.push(written);
      }
    };
    switch (block.type) {
      case "heading": {
        const level = Math.min(Math.max(block.level, 1), 6);
        out.push(markup(`${"#".repeat(level)} ${anchor}${inlineLines(this.inlines(block.content)).join(" ")}`));
        return out;
      }
      case "paragraph":
        push(text(this.paragraph(block.content)));
        break;
      case "list":
        push({ isList: true, isText: false, text: this.list(block) });
        break;
      case "quote":
        push(markup(quoted(this.blocks(block.blocks))));
        break;
      case "code":
        push(markup(fenced(block)));
        break;
      case "definitions":
        for (const entry of block.entries) {
          if (entry.type === "term") {
            push(text(`**${inlineLines(this.inlines(entry.content)).join(" ")}**`));
          } else {
            this.written(entry.blocks).forEach(push);
          }
        }
        break;
      case "table":
        if (block.caption.length > 0) {
          push(text(this.paragraph(block.caption)));
        }
        push(markup(this.table(block.rows)));
        break;
      case "rule":
        push(markup("---"));
        break;
      default:
        throw new TypeError(`Unknown block type: ${block.type}`);
    }
    if (anchor !== "") {
      const first = own[0];
      if (first !== undefined && first.isText) {
        first.text = anchor + first.text;
      } else {
        own.unshift(text(anchor));
      }
    }
    return out.concat(own);
  }

  paragraph(content) {
    return inlineLines(this.inlines(content)).map(escapeLineStart).join("\\\n");
  }

  list({ ordered, start, items }) {
    const written = items.map((item, at) => {
      const marker = ordered ? `${start + at}. ` : "- ";
      let body = "";
      for (const block of this.written(item)) {
        if (body !== "") {
          body += block.isList ? "\n" : "\n\n";
        }
        body += block.text;
      }
      return trimEnd(marker + indentContinuationLines(body, " ".repeat(marker.length)));
    });
    return written.join(written.some((item) => item.includes("\n\n")) ? "\n\n" : "\n");
  }

  table(rows) {
    const cells = rows.map((row) => row.map((cell) => inlineLines(this.inlines(cell.content)).join("<br>").replaceAll("|", "\\|")));
    if (cells.length === 0) {
      return "";
    }
    const width = Math.max(...cells.map((row) => row.length));
    const line = (row) => `| ${[...row, ...Array(width - row.length).fill("")].join(" | ")} |`;
    return [line(cells[0]), line(Array(width).fill("---")), ...cells.slice(1).map(line)].join("\n");
  }

  inlines(content) {
    let out = "";
    for (const inline of content) {
      out += this.inline(inline, out);
    }
    return out;
  }

  inline(inline, out) {
    switch (inline.type) {
      case "text":
        return escapeText(inline.text);
      case "styled": {
        const [open, close] = STYLE_MARKERS[inline.style];
        return open + this.inlines(inline.content) + close;
      }
      case "code":
        return codeSpan(inline.text, out);
      case "link":
        return `[${this.inlines(inline.content)}](${linkDestination(this.href(inline.href))})`;
      case "image": {
        const src = inline.source.type === "asset" ? inline.source.path : inline.source.url;
        return `![${escapeText(inline.alt)}](${linkDestination(src)})`;
      }
      case "line_break":
        return LINE_BREAK;
      case "anchor":
        return this.anchors([inline.id]);
      case "math": {
        const tex = splitWhitespace(inline.tex ?? "").join(" ");
        if (tex === "") {
          return escapeText(inline.text);
        }
        if (this.math) return this.math(tex, inline.display);
        const dollars = inline.display ? "$$" : "$";
        return dollars + tex + dollars;
      }
    }
    throw new TypeError(`Unknown inline type: ${inline.type}`);
  }
}

function quoted(markdown) {
  return lines(markdown).map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
}

function fence(text) {
  let fence = "```";
  while (text.includes(fence)) {
    fence += "`";
  }
  return fence;
}

function fenced(block) {
  const text = block.text.replace(/^\n+|\n+$/g, "");
  return `${fence(text)}${block.language}\n${text}\n${fence(text)}`;
}

module.exports = { Markdown, STYLE_MARKERS, escapeText, escapeLineStart, codeSpan, linkDestination, quoted, fence, fenced };
