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
- **Local-first, optionally shared:** Books remain in your browser by default. On macOS and Linux, connect a local [rknit](https://github.com/ReadKnit/rknit) library from **Settings → MCP**. This shares books with the CLI, the [Mac app](https://github.com/ReadKnit/swiftui), and AI assistants through `rknit mcp`.

<p align="center"><img src="art/toc-selection.png" width="880" alt="ReadKnit New Book dialog with table of contents. Four of 111 pages selected."></p>

<p align="center"><img src="art/export-formats.png" width="880" alt="ReadKnit Export dialog with Reading, Embedding, and PKB format groups. Three formats selected for export as one zip."></p>

## Install

Requires Chrome 134 or later.

1. Download `readknit-*.zip` from the [latest release](https://github.com/ReadKnit/chrome-extension/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

Only fetch content you are permitted to read and use.

## Custom Export Plugins

Add custom export formats from local `.js` files in **Settings → Plugins**.

- Engine plugin contract: [rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md)
- Built-in plugins and Chrome extension manifest (`chrome` export options): [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins)
- Complete working plugin: [examples/asciidoc.js](examples/asciidoc.js)

## Development

The extension uses Manifest V3 and plain ES modules. It has no build step. It uses the [ReadKnit engine](https://github.com/ReadKnit/rknit).

<details>
<summary>Build from source, test, and package</summary>

Clone the repository and install the WebAssembly engine and built-in plugins. This requires the [GitHub CLI](https://cli.github.com/) `gh`. Then load `extension/` unpacked in `chrome://extensions`:

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
scripts/fetch_engine.sh
```

- **Switch engine release:** `scripts/fetch_engine.sh v0.0.4`. It copies plugins from a sibling `../js-plugins` checkout if present. Otherwise it downloads them from GitHub.
- **Refresh built-in plugins after local edits:** `npm run plugins`
- **Run a side-by-side dev build:** `npm run side-by-side`. It creates an isolated copy named `"ReadKnit (<branch>)"` in `dist/side-by-side/`. Load it unpacked alongside your regular copy.
- **Run tests:** `npm test`. It runs Playwright Chromium end-to-end tests and Rust↔JS plugin parity checks. It requires `epubcheck` and a sibling `../rknit` checkout for fixtures. Set `READKNIT_SCREENSHOTS=<dir>` to capture screen snapshots.
- **Package a release zip:** `npm run package`. It builds `dist/readknit-<version>.zip` with the engine, built-in plugins, license, and third-party notices.

</details>

## License

Released under the [MIT License](LICENSE).
