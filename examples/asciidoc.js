// An AsciiDoc export plugin for ReadKnit. It writes one file per section, for
// Asciidoctor or Antora. Each file credits its source and links to the
// previous and next sections and to an index that contains the table of
// contents. The images are written next to the files.
//
// A plugin is a script that sets `module.exports` to `{metadata, render}`.
// Code shared with ReadKnit's other formats comes from the library that the
// extension provides to plugins (`require("readknit/<module>")`, js-plugins/library).
// The engine defines the contract (`rknit-api`). `rknit-wasm` declares it for
// TypeScript (`ReadKnitPlugin`).

"use strict";

const { Links, lines, missingPage, published, sectionsInOrder, slug, sourceHost, splitWhitespace, trim, trimEnd } =
  require("readknit/document");
const { imageSrcAsIs } = require("readknit/html");

const metadata = {
  id: "asciidoc",
  name: "AsciiDoc",
  description: "A file per chapter for Asciidoctor and Antora, with an index of contents, cross references and LaTeX math",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3QgeD0iNSIgeT0iMyIgd2lkdGg9IjIyIiBoZWlnaHQ9IjI2IiByeD0iMyIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNMTAgMTBoNE0xMCAxM2g0IiBzdHJva2U9IiNjMDJjMjgiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PHBhdGggZD0iTTE3IDExLjVoNk0xMCAxOGgxM00xMCAyMmgxMyIgc3Ryb2tlPSIjMzMzIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPg==",
  version: "2.0.0",
};

const INDEX = "index.adoc";

/** Returns `text` escaped so that AsciiDoc shows it literally. Each character
 * that inline markup uses becomes a character reference. So does a hyphen
 * that precedes another hyphen, because the pair would render as a dash.
 * When `lineStart` is true, the text starts a line, and the function also
 * escapes a character that would turn the line into a block, a list item or
 * a comment. */
function asciidoc(text, lineStart = false) {
  const chars = [...text];
  // "1. text" starts a numbered list.
  let numbered = 0;
  while (lineStart && numbered < chars.length && /[0-9]/.test(chars[numbered])) {
    numbered += 1;
  }
  return chars
    .map((c, i) => {
      const markup =
        "*_`#^~+[]{}|\\<>&".includes(c) ||
        (c === "-" && chars[i + 1] === "-") ||
        (lineStart && i === 0 && ".=:-/".includes(c)) ||
        (numbered > 0 && i === numbered && c === ".");
      return markup ? `&#${c.codePointAt(0)};` : c;
    })
    .join("");
}

/** Returns the delimiter for a block that contains `text`: `mark` repeated
 * `least` times, or more if needed so that no line of the text closes the
 * block early. */
function fence(text, mark, least) {
  let fence = mark.repeat(least);
  const trimmed = lines(text).map(trimEnd);
  while (trimmed.includes(fence)) {
    fence += mark;
  }
  return fence;
}

/** Returns `address` in the form a `link:` macro accepts, so that it is read
 * literally. The address is passed through between `++`. An address that
 * contains `++` would end the passthrough early, so it uses the `pass`
 * macro instead, with its closing brackets escaped. */
const linkTarget = (address) => (address.includes("++") ? `pass:[${address.replaceAll("]", "\\]")}]` : `++${address}++`);

const STYLES = {
  strong: (content) => `**${content}**`,
  emphasis: (content) => `__${content}__`,
  strikethrough: (content) => `[.line-through]##${content}##`,
  superscript: (content) => `^${content}^`,
  subscript: (content) => `~${content}~`,
  keyboard: (content) => `[.kbd]##${content}##`,
};

/** Returns a function that renders a section's blocks as AsciiDoc.
 * `localize` returns a link's address in the form the section's file uses. */
function blocksWriter(localize) {
  // `within` describes the link context of an inline. It is `null` for plain
  // text. For a link's content it is `{href}`: the link's address when the
  // link contains only images (each image then represents the link), otherwise
  // no address.

  /** Renders the content of a block. The first text starts a line, and so
   * does any text that follows a line break. */
  function inlines(content, within) {
    let lineStart = true;
    let out = "";
    for (const inline of content) {
      out += write(inline, within, lineStart);
      lineStart = inline.type === "line_break";
    }
    return out;
  }

  /** Renders content inside a style or a link, after the opening markup. */
  const inner = (content, within) => content.map((inline) => write(inline, within, false)).join("");

  function write(inline, within, lineStart) {
    switch (inline.type) {
      case "text":
        return asciidoc(inline.text, lineStart);
      case "styled":
        return STYLES[inline.style](inner(inline.content, within));
      case "code":
        return `\`\`${asciidoc(inline.text)}\`\``;
      case "link": {
        const href = localize(inline.href);
        const imagesOnly =
          inline.content.some((part) => part.type === "image") &&
          inline.content.every((part) => part.type === "image" || (part.type === "text" && trim(part.text) === ""));
        const content = inner(inline.content, { href: imagesOnly ? href : null });
        if (within !== null || imagesOnly) {
          return content;
        }
        if (href.includes(":")) {
          return `link:${linkTarget(href)}[${content}]`;
        }
        return `xref:${href.startsWith("#") ? href.slice(1) : href}[${content}]`;
      }
      case "image": {
        const link = within === null ? null : within.href;
        if (within !== null && link === null) {
          return asciidoc(inline.alt);
        }
        const src = imageSrcAsIs(inline.source);
        const alt = inline.alt.replaceAll('"', '\\"').replaceAll("]", "\\]");
        const linked = link === null ? "" : `,link="${link.replaceAll(" ", "%20")}"`;
        return `image:${src.replaceAll(" ", "%20")}["${alt}"${linked}]`;
      }
      case "line_break":
        return " +\n";
      case "anchor":
        return `[[${inline.id}]]`;
      case "math":
        if (inline.tex) {
          const tex = splitWhitespace(inline.tex).join(" ");
          return `latexmath:[${tex.replaceAll("]", "\\]")}]`;
        }
        return asciidoc(inline.text);
    }
    throw new TypeError(`An inline of the type ${inline.type}`);
  }

  /** Renders `blocks`. `lists` is the number of lists that enclose them. */
  const blocks = (blocks, lists) => blocks.map((block) => writeBlock(block, lists));

  function writeBlock(block, lists) {
    const id = block.id ?? null;
    const named = id === null ? "" : `[[${id}]]\n`;
    const places = (block.anchors ?? []).map((anchor) => `[[${anchor}]]\n`).join("");
    return places + writeKind(block, id, named, lists);
  }

  function writeKind(block, id, named, lists) {
    const oneLine = (content) => inlines(content, null).replaceAll(" +\n", " ");
    switch (block.type) {
      case "heading": {
        const level = "=".repeat(Math.min(block.level, 5) + 1);
        return `${id === null ? "[discrete]" : `[discrete#${id}]`}\n${level} ${oneLine(block.content)}`;
      }
      case "paragraph":
        return named + trim(inlines(block.content, null));
      case "list": {
        const items = block.items.map((item) => listItem(item, block.ordered, lists + 1));
        const start = block.ordered && block.start !== 1 ? `[start=${block.start}]\n` : "";
        return named + start + items.join("\n");
      }
      case "quote": {
        const content = blocks(block.blocks, lists).join("\n\n");
        const delimiter = fence(content, "_", 4);
        return `${named}${delimiter}\n${content}\n${delimiter}`;
      }
      case "code": {
        const delimiter = fence(block.text, "-", 4);
        const source = block.language ? `[source,${block.language}]\n` : "";
        return `${named}${source}${delimiter}\n${block.text.replace(/^\n+|\n+$/g, "")}\n${delimiter}`;
      }
      case "definitions": {
        const entries = block.entries.map((entry) =>
          entry.type === "term" ? `${oneLine(entry.content)}::` : blocks(entry.blocks, lists).join("\n+\n"),
        );
        return named + entries.join("\n");
      }
      case "table": {
        if (block.rows.length === 0) {
          return "";
        }
        const columns = Math.max(...block.rows.map((row) => row.length));
        const header = block.rows[0].length > 0 && block.rows[0].every((cell) => cell.header);
        const rows = block.rows.map(
          (row) => row.map((cell) => `| ${inlines(cell.content, null)} `).join("") + "| ".repeat(columns - row.length),
        );
        const caption = block.caption.length === 0 ? "" : `.${oneLine(block.caption)}\n`;
        const options = header ? ',options="header"' : "";
        return `${named}${caption}[cols="${columns}*"${options}]\n|===\n${rows.join("\n")}\n|===`;
      }
      case "rule":
        return `${named}'''`;
    }
    throw new TypeError(`A block of the type ${block.type}`);
  }

  /** Renders a list item. The item's leading paragraph is written on the
   * item's line, with its anchors before its text, so the list stays as
   * compact as it was on its page. The blocks that follow are attached to the
   * item. */
  function listItem(item, ordered, depth) {
    let lead = "";
    let rest = item;
    const first = item[0];
    if (first !== undefined && first.type === "paragraph") {
      for (const id of [...(first.anchors ?? []), ...(first.id == null ? [] : [first.id])]) {
        lead += `[[${id}]]`;
      }
      lead += inlines(first.content, null);
      rest = item.slice(1);
    }
    const attached = blocks(rest, depth).map((block) => `\n+\n${block}`);
    return `${(ordered ? "." : "*").repeat(depth)} ${trim(lead) || "{empty}"}${attached.join("")}`;
  }

  return (section) => blocks(section.blocks, 0);
}

/** Returns the file of a section: its title, credits and content, and the
 * links to the previous section, the next section and the index. */
function sectionFile(document, sections, paths, links, at) {
  const section = sections[at];
  const path = paths[at];
  let out = `= ${asciidoc(section.title, true)}\n:stem: latexmath\n`;
  if (document.details.lang_code) {
    out += `:lang: ${document.details.lang_code.toLowerCase()}\n`;
  }
  out += "\n";
  const { author, source } = section.attribution;
  const host = sourceHost(section);
  const day = published(section);
  const credits = [
    author && `By ${asciidoc(author)}`,
    host !== null && `Source: link:${linkTarget(source)}[${asciidoc(host)}]`,
    day !== null && `Published ${asciidoc(day.text)}`,
  ].filter(Boolean);
  if (credits.length > 0) {
    out += `__${credits.join(" · ")}__\n\n`;
  }
  const failed = missingPage(document, section);
  if (failed !== undefined) {
    out += `IMPORTANT: This page couldn't be read. ${asciidoc(failed.reason)}\n\n`;
  }
  for (const block of blocksWriter((href) => links.localize(href, path))(section)) {
    out += `${block}\n\n`;
  }
  const title = (i) => asciidoc(sections[i].title);
  const previous = at > 0 ? `xref:${paths[at - 1]}[← ${title(at - 1)}]` : null;
  const next = at + 1 < paths.length ? `xref:${paths[at + 1]}[${title(at + 1)} →]` : null;
  const around = [previous, `xref:${INDEX}[Contents]`, next].filter((link) => link !== null);
  return `${out}'''\n\n${around.join(" · ")}\n`;
}

/** Returns the index file: the document's title, author and description,
 * followed by every section, nested as in the document. */
function indexFile(document, paths) {
  const { title, author, description } = document.details;
  let out = `= ${asciidoc(title, true)}\n\n`;
  if (author) {
    out += `__By ${asciidoc(author)}__\n\n`;
  }
  if (description) {
    out += `${asciidoc(description, true)}\n\n`;
  }
  out += "== Contents\n\n";
  let next = 0;
  const contents = (sections, depth) =>
    sections.forEach((section) => {
      out += `${"*".repeat(depth)} xref:${paths[next++]}[${asciidoc(section.title)}]\n`;
      contents(section.sections, depth + 1);
    });
  contents(document.sections, 1);
  return out;
}

function render(document, capabilities, output) {
  const sections = sectionsInOrder(document);
  // Files are numbered in reading order, so a folder listing shows them in
  // that order.
  const digits = Math.max(2, String(sections.length).length);
  const paths = sections.map((section, at) => `${String(at + 1).padStart(digits, "0")}-${slug(section.title)}.adoc`);
  // A link to a section of the document points to that section's file and to
  // the anchor it names. A link to a page outside the document is unchanged.
  const links = new Links(document, (order) => paths[order - 1]);
  sections.forEach((_, at) => output.write(paths[at], sectionFile(document, sections, paths, links, at)));
  output.write(INDEX, indexFile(document, paths));
  for (const asset of document.assets) {
    output.write(asset.path, asset.data);
  }
}

module.exports = { metadata, render };
