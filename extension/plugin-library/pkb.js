"use strict";

const { cleanStem } = require("readknit/document");

const yamlQuote = (value) =>
  `"${value.replaceAll("\r", "").replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : `\\${c}`))}"`;

function safeNoteTitle(raw, fallback) {
  const cleaned = cleanStem(raw, 64, "#^[]");
  return cleaned.replace(/^[\p{White_Space}.-]+|[\p{White_Space}.-]+$/gu, "") || fallback;
}

function noteStems(sections) {
  const digits = Math.max(2, String(sections.length).length);
  return sections.map((section, i) => `${String(i + 1).padStart(digits, "0")} ${safeNoteTitle(section.title, "Chapter")}`);
}

module.exports = { safeNoteTitle, noteStems, yamlQuote };
