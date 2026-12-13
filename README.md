<p align="center"><img src="extension/icons/icon128.png" width="96" alt="ReadKnit"></p>

# ReadKnit for Chrome

Turn web pages into offline books and structured exports directly in Chrome. ReadKnit discovers a site's table of contents, downloads the pages you choose into a local library, and exports books in ten formats (individually or bundled as one `.zip`):

- **Offline reading:** EPUB and GitHub Markdown
- **AI and retrieval:** JSONL and Embedding Chunks
- **Knowledge bases:** Obsidian/Foam vault, TextPack, Logseq graph, Roam Research JSON, and Notion archive
- **Cloud docs:** Single-file HTML for Google Docs and Confluence

<p align="center"><img src="docs/demo.gif" width="880" alt="ReadKnit for Chrome discovers a table of contents, fetches chapters in the background, previews them with customizable reading themes, searches full text, and exports EPUB and Obsidian formats"></p>

The demo above fetches a chapter from [The Rust Programming Language](https://doc.rust-lang.org/book/) (dual-licensed under MIT and Apache 2.0).

## Highlights

- **Table-of-contents discovery:** Finds chapter lists, article lists, RSS/Atom feeds, and sitemaps automatically—or reorder chapters, paste URLs, and use **Pick in Page** to click any link section directly on the page.
- **Captures pages as you see them:** Fetches in the background without opening tabs, rendering dynamic pages with your browser session so pages behind your sign-ins are captured cleanly.
- **Built-in library and reader:** Browse books grouped by site, search full text across every chapter, customize themes, fonts, width, and text size in **Reading Tools**, listen with local **Speak** voices, watch sources for new pages, and style books with Custom CSS.
- **Sandboxed export plugins:** Every format runs in an isolated JavaScript sandbox with no network or Chrome API access. Built-in plugins ship from [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins) with opt-in updates, and you can load custom `.js` plugins from disk.
- **Local-first, optionally shared:** Books stay privately in your browser by default. On macOS and Linux, connect your local [rknit](https://github.com/ReadKnit/rknit) library from **Settings → MCP** to share books with the CLI, the [Mac app](https://github.com/ReadKnit/swiftui), and AI assistants via `rknit mcp`.

## Install

Requires Chrome 134 or later.

1. Download `readknit-*.zip` from the [latest release](https://github.com/ReadKnit/chrome-extension/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

Only fetch content you are permitted to read and use.

## Custom Export Plugins

Add custom export formats from local `.js` files in **Settings → Plugins**. See [rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md) for the engine plugin contract, [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins) for the built-in plugins and Chrome extension manifest (`chrome` export options), and [examples/asciidoc.js](examples/asciidoc.js) for a complete working plugin.

## Development

The extension uses Manifest V3 and plain ES modules (no build step), powered by the [ReadKnit engine](https://github.com/ReadKnit/rknit).

<details>
<summary>Build from source, test, and package</summary>

Clone the repository and install the WebAssembly engine and built-in plugins (requires the [GitHub CLI](https://cli.github.com/) `gh`), then load `extension/` unpacked in `chrome://extensions`:

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
scripts/fetch_engine.sh
```

- **Switch engine release:** `scripts/fetch_engine.sh v0.0.4` (copies plugins from a sibling `../js-plugins` checkout if present, or downloads them from GitHub).
- **Refresh built-in plugins after local edits:** `npm run plugins`
- **Run a side-by-side dev build:** `npm run side-by-side` creates an isolated copy named `"ReadKnit (<branch>)"` in `dist/side-by-side/` to load unpacked alongside your regular copy.
- **Run tests:** `npm test` runs Playwright Chromium end-to-end tests and Rust↔JS plugin parity checks (requires `epubcheck` and a sibling `../rknit` checkout for fixtures). Set `READKNIT_SCREENSHOTS=<dir>` to capture screen snapshots.
- **Package a release zip:** `npm run package` builds `dist/readknit-<version>.zip` with the engine, built-in plugins, license, and third-party notices.

</details>

## Privacy & License

ReadKnit runs locally with no account, analytics, or telemetry—see [PRIVACY.md](PRIVACY.md) for full details.

Released under the [MIT License](LICENSE).
