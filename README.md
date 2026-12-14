<p align="center"><img src="art/banner.png" width="880" alt="ReadKnit: save whole sites, not single pages. Read them offline, search them, or send them to your notes and AI tools."></p>

# ReadKnit for Chrome

**Save whole sites, not single pages.** Select documentation, a tutorial series, or an online book. ReadKnit finds the table of contents. You select the pages. It saves them in order as one book on your device. Read offline. Search full text. Export to notes and AI tools.

Every book exports to ten formats, individually or bundled as one `.zip`:

- **Offline reading:** EPUB and GitHub Markdown
- **AI and retrieval:** JSONL and Embedding Chunks
- **Knowledge bases:** Obsidian/Foam vault, TextPack, Logseq graph, Roam Research JSON, and Notion archive
- **Cloud docs:** Single-file HTML for Google Docs and Confluence

<p align="center"><img src="art/demo.svg" width="880" alt="ReadKnit discovers a table of contents, fetches chapters in the background, previews them with customizable reading themes, searches full text, and exports EPUB and Obsidian formats"></p>

The demo shows a chapter from [The Rust Programming Language](https://doc.rust-lang.org/book/) (dual-licensed under MIT and Apache 2.0).

## Highlights

- **Table-of-contents discovery:** Finds chapter lists, article lists, RSS/Atom feeds, and sitemaps. You can also reorder chapters, paste URLs, or use **Pick in Page** to select a link section on the page.
- **Page capture:** Fetches pages in the background without opening tabs. It renders dynamic pages with your browser session, including pages behind sign-in.
- **Library and reader:** Browse books grouped by site. Search full text across chapters. Adjust themes, fonts, width, and text size in **Reading Tools**. Listen with local **Speak** voices. Monitor sources for new pages. Style books with Custom CSS.
- **Sandboxed export plugins:** Each format runs in an isolated JavaScript sandbox. It has no network access and no Chrome API access. Built-in plugins ship from [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins). Updates are opt-in. You can load custom `.js` plugins from disk.
- **Local-first, optionally shared:** Books remain in your browser by default. On macOS and Linux you can make your library MCP ready by installing the [rknit](https://github.com/ReadKnit/rknit) tool and update MCP settings in **Settings → MCP**. This shares stored documents with the `rknit` tool and its MCP.

<p align="center"><img src="art/toc-selection.png" width="880" alt="ReadKnit New Book dialog with table of contents. Four of 111 pages selected."></p>

<p align="center"><img src="art/export-formats.png" width="880" alt="ReadKnit Export dialog with Reading, Embedding, and PKB format groups. Three formats selected for export as one zip."></p>

## Install

Requires Chrome 134 or later.

1. Download `readknit-*.zip` from the [latest release](https://github.com/ReadKnit/chrome-extension/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

Only fetch content you are permitted to read and use.

## Custom export plugins

Add a format from a local `.js` file in **Settings → Plugins**. [examples/asciidoc.js](examples/asciidoc.js) is a complete plugin. The format is documented in [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins).

## Development

The extension is Manifest V3 and plain ES modules. There is no build step. Clone it, install dependencies, and load `extension/` unpacked:

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
npm install
```

Open `chrome://extensions`, turn on **Developer mode**, and load `extension/`. `npm install` fetches the pinned engine package and the built-in export plugins.

- **Side-by-side copy:** `npm run side-by-side` writes `"ReadKnit (<branch>)"` to `dist/side-by-side/`. Load that folder unpacked next to your regular copy.
- **Package:** `npm run package` writes `dist/readknit-<version>.zip` with the engine, built-in plugins, license, and third-party notices.
- **Tests:** `npm test` runs the Playwright tests. Install Chromium with `npx playwright install chromium`, and have `epubcheck` on your `PATH`. The tests serve saved pages from a checkout of [ReadKnit/rknit](https://github.com/ReadKnit/rknit) at `../rknit`, and one test builds the `rknit` command from that checkout. Set `READKNIT_SCREENSHOTS=<dir>` to save screenshots.

### Export formats

A change to a built-in format belongs in [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins). Clone it next to this repository and run `npm run plugins` to copy it into `extension/plugins/`. A format only you need stays a local `.js` file, as above.

### Another engine build

`scripts/fetch_engine.sh` installs a released engine package: the version in `package.json`, or the version you name (`scripts/fetch_engine.sh v0.0.4`). It needs the [GitHub CLI](https://cli.github.com/) `gh`. Change the engine in [ReadKnit/rknit](https://github.com/ReadKnit/rknit) when the extension needs behavior that release does not have.

## License

Released under the [MIT License](LICENSE).
