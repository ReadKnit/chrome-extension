# The extension's plugins

ReadKnit for Chrome writes every export format with a plugin. A plugin is a script that the extension runs in its sandbox. It follows the engine's contract ([rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md)): its metadata, and `render(document, capabilities, output)`.

- **The ten ReadKnit provides** ([js-plugins](https://github.com/ReadKnit/js-plugins), listed in its `index.json`): `epub`, `markdown`, `jsonl`, `chunks`, `obsidian`, `textpack`, `logseq`, `roam`, `notion` and `html`. Each is the script `<id>.js`, named after the id of the format it writes.
  - The extension ships with them in `extension/plugins`. `scripts/fetch_plugins.sh` installs them there: it copies them from a `js-plugins` checkout beside this folder, or downloads them if there is none.
  - The extension installs a later version of them from the repository when the user chooses to (see below).
  - Settings → Plugins lists them as built in, each with a switch. A plugin that is switched off is removed from Export until it is switched on again.
  - They are the only writers of their formats. The engine that the extension runs has no exporter.
  - Each writes the same output as the Rust plugin for its format (the one that the command line and the Mac app register, [rknit/exporters](https://github.com/ReadKnit/rknit/tree/main/exporters)), file for file and name for name.
- **Those a user adds** in Settings → Plugins, from files. An added plugin that has the id of a provided plugin replaces it. Any other added plugin is a separate format, listed in Export in the group its manifest names, or under Plugins. [examples/asciidoc.js](examples/asciidoc.js) is an example: AsciiDoc, one file per chapter, for Asciidoctor and Antora.

When one format is chosen, it is saved as its plugin wrote it: a single file under the name the plugin gave it, or several files in a zip named after the book and the format. When several formats are chosen, they are saved as one zip, each in the folder of its format's group (`reading`, `embedding`, `pkb`, `cloud-docs`, or `plugins` for a plugin that names no group).

## A plugin's manifest

A plugin's manifest is the `chrome` object that its script exports (`module.exports = { metadata, render, chrome }`). It describes the plugin to this extension only. It sits beside the `metadata` and `render` of the engine's contract and is not part of that contract. [js-plugins](https://github.com/ReadKnit/js-plugins#a-plugins-manifest-for-the-extension) documents its fields. `extension/plugin-manifest.js` validates a manifest when a plugin is read, and reports what is wrong with it.

- `group`: the group in which Export lists the format. It is one of the extension's groups (`exports.js` `EXPORT_GROUPS`).
- `action`: the label of the button that exports the format alone.
- `options`: the options the user sets for the plugin, `[{ group, fields: [{ name, desc, required, type }] }]`. A field's `type` is a number, a string, a bool or a tokenizer, with its bounds and its default.
  - Export shows the options under the format while it is chosen (`plugin-options.js`). Each type is shown the same way for every plugin.
  - Each value the user sets is validated against its field and stored in the extension's storage under the plugin's id (`pluginOptions`).
  - The stored values are removed when a plugin that the user added is removed.

## How ReadKnit's plugins are updated

The service worker has the engine check the repository once a day, when the extension is installed or updated, and when the user asks in Settings → Plugins (`extension/plugin-repository.js`).

A check downloads no script. It requests from GitHub the commit that `main` points to, and reads the index at that commit. The index specifies the plugins' version and what each version changes (`version`, and `changes`, the latest first, each `{version, changes: [a line]}`).

When that version is later than the one in use:

- Settings → Plugins shows it, with the changes of that version and of every version since the one in use.
- The Settings button is marked wherever it appears.
- Nothing more happens until the user chooses Update.

When the user chooses Update, the extension does the following, in order:

1. It downloads the index and every script the index lists, at the commit the check read.
2. It reads each plugin with that commit's library, in the same way that it reads a plugin a user adds. The engine validates the plugin's metadata and the extension validates its manifest.
3. Only then does it store them in the origin private file system (`plugins-update/<commit>/`) and record the commit as the one in use.

A commit that contains a script that is not a plugin is not installed, and Settings states why. The plugins in use remain. A new version of the extension discards the downloaded update, because it ships with its own plugins, and checks again.

## What the extension gives a plugin

A plugin's script runs as the body of a function whose parameters are `module`, `exports` and `require`. `require` provides two things, and nothing else:

**The library** ([js-plugins/library](https://github.com/ReadKnit/js-plugins/tree/main/library)) is the code that the formats share. It is written once and updated with the plugins. `require("readknit/<name>")` returns the module `library/<name>.js`.

- `readknit/document`: what every renderer reads from a document, and text handling that matches the engine's.
  - The document's sections in reading order (`sectionsInOrder`).
  - The page that a section represents when the read could not fetch it (`missingPage`).
  - The text of the document's content (`plainText`, `inlinesText`).
  - Its inlines (`visitInlines`).
  - The links between sections (`Links`, `pageKey`, `anchorId`).
  - When a page was published and where it comes from (`published`, `sourceHost`).
  - A title's slug and the file name an export is saved under (`slug`, `safeExportStem`).
  - Base64 and the images' media types.
  - Text as the engine handles it: Unicode white space (`trim`, `splitWhitespace`), `lines`, UTF-8 (`encodeUtf8`, `decodeUtf8Lossy`), `percentDecodeStr`, `encodeMinimal`.
- `readknit/markdown`: content as Markdown. It provides `Markdown`, `escapeText`, a line escaped so that it reads as text (`escapeLineStart`), a code span (`codeSpan`), `linkDestination`, `STYLE_MARKERS`, the lines of a quote (`quoted`), and a fenced code block (`fence`, `fenced`).
- `readknit/html`: content as XHTML. It provides `Html`, `imageSrcAsIs` and `escaped`.
- `readknit/pkb`: what the knowledge-base formats share. It provides a title as a note's name (`safeNoteTitle`) and a value quoted for YAML (`yamlQuote`).

**The extension's own data for the book**, available while a plugin renders: `require("readknit-chrome")`.

- `css`: the CSS the user set for the book, or for its site.
- `cover`: the cover that the extension draws for the book, `{type, data}`.
- `options`: the plugin's own options, which are the ones its manifest declares. Each is keyed by its field's name and has the value the user set. A tokenizer option is the tokenizer chosen, `{name, format, bytes}`, or `null` for the estimate.

These values belong to the extension and are passed to the sandbox with the book. They are not part of the engine's contract and do not pass through the engine.

**A plugin also has what a browser worker has, except the network.** A plugin's script runs in a worker of the extension's sandboxed page. The worker has no network access, no extension API and no access to the extension's storage. The plugin's `render` may return a promise, which the sandbox waits for, for at most one minute. `epub.js` uses both the worker's APIs and a promise. It redraws a book's WebP pictures, which older readers cannot show, with the worker's `createImageBitmap` and `OffscreenCanvas`, so it renders asynchronously. Where `createImageBitmap` is not available, a picture is kept unchanged.

**The EPUB plugin enabled lays out the preview**: the library page shows a chapter as the files that plugin writes, with its chapters in the order of its package's spine (`META-INF/container.xml`, then the package's `itemref`s). When no EPUB plugin is enabled, the one ReadKnit provides lays out the preview, even though it is switched off for Export.

**The chunks plugin ReadKnit provides checks a tokenizer** that is downloaded or imported, before the tokenizer is stored. A tokenizer that the plugin cannot count with is refused, with the reason.

## How they are held to the exporters

- [tests/plugins.test.mjs](tests/plugins.test.mjs) runs each plugin ReadKnit provides, as installed in `extension/plugins`, the way the sandbox runs it, through the extension's engine. It compares the plugin's output, byte for byte, with the output of the Rust plugin for the same format.
  - The expected output is stored in [tests/fixtures/plugin-exports.json](tests/fixtures/plugin-exports.json), as one digest per file. The digests were recorded while the extension's engine still ran the Rust plugins and each export was identical to theirs.
  - `READKNIT_UPDATE_EXPORTS=1 node --test tests/plugins.test.mjs` records what the plugins write now. Use it for an intended change.
  - The test covers seven documents of the engine's fixtures: the handbook, the tutorials, the formulas, every kind of markup, a page of every script, a document of edge cases, and a document of one empty section.
  - The exception is the EPUB of the tutorials. `epub.js` redraws its WebP picture with the browser's decoder, which Node does not have. The test in Chrome covers that case.
  - The test also covers EPUB with a cover and CSS; Embedding Chunks of three sizes with each kind of tokenizer.json, and with a .tiktoken; and several formats together as one zip.
- [tests/extension.test.mjs](tests/extension.test.mjs) exports in Chrome, from a book fetched there. It covers:
  - each format alone, saved under its format's name;
  - the EPUB with the book's CSS and cover;
  - the chunks with the size and tokenizer set in Export;
  - a plugin's options as its manifest declares them;
  - ReadKnit's plugins updated from a repository that changed;
  - two formats together, and all ten as one zip, each in its group's folder;
  - a page's WebP pictures in the EPUB as a JPEG and, with transparency, a PNG (in Markdown, as the site served them);
  - an added plugin with a format's id replacing that format;
  - the preview as an added EPUB plugin lays it out;
  - a tokenizer that the chunks plugin refuses, downloaded or imported.
