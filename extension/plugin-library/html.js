"use strict";

const { trim } = require("readknit/document");

const STYLE_ELEMENTS = { strong: "strong", emphasis: "em", strikethrough: "del", superscript: "sup", subscript: "sub", keyboard: "kbd" };

const escaped = (text, inAttribute = false) =>
  text.replace(/[&<>"\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, (c) =>
    c === '"' ? (inAttribute ? "&quot;" : c) : ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? "",
  );

const attribute = (name, value) => ` ${name}="${escaped(value, true)}"`;

const anchorMarker = (element, id) => `<${element}${attribute("id", id)}></${element}>`;

const imageSrcAsIs = (source) => (source.type === "asset" ? source.path : source.url);

class Html {
  constructor({ href, imageSrc }) {
    this.href = href;
    this.imageSrc = imageSrc;
  }

  blocks(blocks) {
    return blocks.map((block) => this.block(block)).join("");
  }

  open(element, block) {
    const before = (block.anchors ?? []).map((id) => anchorMarker("div", id)).join("");
    return `${before}<${element}${block.id == null ? "" : attribute("id", block.id)}`;
  }

  block(block) {
    switch (block.type) {
      case "heading": {
        const element = `h${Math.min(Math.max(block.level, 1), 6)}`;
        return `${this.open(element, block)}>${this.inlines(block.content, false)}</${element}>`;
      }
      case "paragraph":
        return `${this.open("p", block)}>${this.inlines(block.content, false)}</p>`;
      case "list": {
        const element = block.ordered ? "ol" : "ul";
        const start = block.ordered && block.start !== 1 ? attribute("start", String(block.start)) : "";
        const items = block.items.map((item) => `<li>${this.item(item)}</li>`).join("");
        return `${this.open(element, block)}${start}>${items}</${element}>`;
      }
      case "quote":
        return `${this.open("blockquote", block)}>${this.blocks(block.blocks)}</blockquote>`;
      case "code": {
        const language = block.language === "" ? "" : attribute("class", `language-${block.language}`);
        return `${this.open("pre", block)}><code${language}>${escaped(block.text)}</code></pre>`;
      }
      case "definitions": {
        const entries = block.entries.map((entry) =>
          entry.type === "term" ? `<dt>${this.inlines(entry.content, false)}</dt>` : `<dd>${this.blocks(entry.blocks)}</dd>`,
        );
        return `${this.open("dl", block)}>${entries.join("")}</dl>`;
      }
      case "table": {
        const caption = block.caption.length === 0 ? "" : `<caption>${this.inlines(block.caption, false)}</caption>`;
        const cell = ({ header, content }) => {
          const element = header ? "th" : "td";
          return `<${element}>${this.inlines(content, false)}</${element}>`;
        };
        const rows = block.rows.map((row) => `<tr>${row.map(cell).join("")}</tr>`).join("");
        return `${this.open("table", block)}>${caption}<tbody>${rows}</tbody></table>`;
      }
      case "rule":
        return `${this.open("hr", block)} />`;
    }
    throw new TypeError(`Unknown block type: ${block.type}`);
  }

  item(item) {
    const first = item[0];
    if (first === undefined || first.type !== "paragraph") {
      return this.blocks(item);
    }
    const places = [...(first.anchors ?? []), ...(first.id == null ? [] : [first.id])];
    return places.map((id) => anchorMarker("span", id)).join("") + this.inlines(first.content, false) + this.blocks(item.slice(1));
  }

  inlines(content, inLink) {
    return content.map((inline) => this.inline(inline, inLink)).join("");
  }

  inline(inline, inLink) {
    switch (inline.type) {
      case "text":
        return escaped(inline.text);
      case "styled": {
        const element = STYLE_ELEMENTS[inline.style];
        return `<${element}>${this.inlines(inline.content, inLink)}</${element}>`;
      }
      case "code":
        return `<code>${escaped(inline.text)}</code>`;
      case "link":
        return inLink
          ? this.inlines(inline.content, true)
          : `<a${attribute("href", this.href(inline.href))}>${this.inlines(inline.content, true)}</a>`;
      case "image": {
        const { source, alt } = inline;
        const src = this.imageSrc(source);
        if (src !== null) {
          return `<img${attribute("src", src)}${attribute("alt", alt)} />`;
        }
        const text = escaped(trim(alt) === "" ? "Image" : trim(alt));
        return inLink ? text : `<a${attribute("href", imageSrcAsIs(source))}>${text}</a>`;
      }
      case "line_break":
        return "<br />";
      case "anchor":
        return anchorMarker("span", inline.id);
      case "math": {
        const display = inline.display ? attribute("display", "block") : "";
        const alt = attribute("alttext", (inline.tex ?? "") === "" ? inline.text : inline.tex);
        return `<math xmlns="http://www.w3.org/1998/Math/MathML"${display}${alt}>${inline.mathml}</math>`;
      }
    }
    throw new TypeError(`Unknown inline type: ${inline.type}`);
  }
}

module.exports = { Html, imageSrcAsIs, escaped };
