<p align="center"><img src="art/banner.png" width="880" alt="ReadKnit links web pages together in a book you can read offline, search, and export."></p>

# ReadKnit for Chrome

**Turn a website into a searchable offline book.** Save a whole documentation site, a tutorial series, or a few posts from a blog. ReadKnit finds the table of contents. You choose the pages and their order.

Start reading as soon as the first page is saved. Search across your library and export books to your e-reader, notes, or AI tools.

Your books stay in Chrome by default. No account, no analytics, no ReadKnit servers.

[Install](#install) · [Save your first book](#save-your-first-book) · [Export formats](#export-formats) · [Development](#development)

<p align="center"><img src="art/demo.svg" width="880" alt="ReadKnit saves four pages of the Rust book, switches reading themes, highlights a search result, and exports the selected formats."></p>

The demo uses [The Rust Programming Language](https://doc.rust-lang.org/book/), dual-licensed under MIT and Apache 2.0.

## Install

Requires Chrome 134 or later.

1. Download `readknit-*.zip` from the [latest release](https://github.com/ReadKnit/chrome-extension/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

## Save your first book

Try saving just the chapter on ownership from *The Rust Programming Language*.

1. Open [What Is Ownership?](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html) and click the ReadKnit icon in Chrome.
2. In **New Book**, select **4. Understanding Ownership**, **4.2. References and Borrowing**, and **4.3. The Slice Type**. ReadKnit already includes the page you’re on (4.1).
3. Click **Fetch 4 Pages**. Track progress as ReadKnit saves a clean, linked copy of the chapter in the background.
4. Open **Library** and search for `borrowing`. Select a result to jump to the highlighted passage.

<p align="center"><img src="art/toc-selection.png" width="880" alt="The New Book dialog shows the chapter overview and three sections on ownership selected out of 111 pages."></p>

### Choose your own pages

ReadKnit finds chapter lists, article lists, RSS and Atom feeds, and sitemaps. Use **Pick in Page** to select a group of links on the page. You can also paste extra URLs and drag pages into reading order.

Pages load in your existing Chrome session without opening extra tabs. That includes dynamically rendered articles and pages you’re signed in to read. Save only content you have permission to read and use.

ReadKnit works best on sites designed for reading. Interactive web apps may not work offline.

## Read and update your books

- **Browse** books by site in **Library**. Jump between chapters offline or search the full text of every book at once.
- **Customize** the theme, font, column width, and text size in **Reading Tools**, or add your own CSS.
- **Listen** to a chapter with **Speak**, which uses voices on your device.
- **Schedule checks** for new pages. Choose which ones to add to your existing book.

## Export formats

Select one or more books and choose any combination of the ten built-in formats. ReadKnit bundles multiple books, formats, or files into a single ZIP and remembers your format choices for next time.

<p align="center"><img src="art/export-formats.png" width="880" alt="The Export dialog shows EPUB, GitHub Markdown, and an Obsidian or Foam vault selected for one ZIP download."></p>

| Format | What you get |
| --- | --- |
| **EPUB** | An EPUB 3 book with a cover, table of contents, styles, and MathML. |
| **GitHub Markdown** | One Markdown file per section, with links between files, local images, and a `README.md` index. |
| **Sections JSONL** | One JSON record per section with plain text, XHTML, and metadata. |
| **Embedding Chunks** | Passages sized to a token budget, with citations and image descriptions in `.chunks.jsonl`. |
| **Obsidian / Foam Vault** | Markdown notes with YAML front matter, an index, wiki links to headings, and embedded images. |
| **TextPack** | A `.textpack` archive containing Markdown, metadata, and assets for apps such as Bear, Ulysses, and Craft. |
| **Logseq Outliner** | Markdown pages with namespaces, page properties, and nested outline blocks. |
| **Roam Research** | An importable `.roam.json` graph with nested blocks and block references. |
| **Notion Import** | A ZIP with nested subpages, a `Chapters.csv` database, and TeX equations. |
| **Google Docs & Confluence** | A single HTML file with embedded images and a table of contents. |

### Add a custom export format

Load a local `.js` file in **Settings → Plugins**. Start with the [AsciiDoc example](examples/asciidoc.js) or see the [plugin documentation](https://github.com/ReadKnit/js-plugins).

All export plugins run in isolated JavaScript sandboxes without network or Chrome API access. Updates to the bundled plugins are opt-in.

## Connect an AI assistant

Fetching, reading and exporting books in Chrome works without installing the CLI. On macOS and Linux, you can also share your library with [`rknit`](https://github.com/ReadKnit/rknit) and its Model Context Protocol (MCP) server. Follow **Settings → MCP** on that computer. After you enable sharing, the pane shows the command for your assistant with the exact library path.

## Development

ReadKnit uses Manifest V3 and plain ES modules. You need Node.js, npm, Bash, curl, and tar.

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
scripts/fetch_engine.sh
```

The script downloads the pinned engine archive into `vendor/` before running npm. A fresh checkout needs this download because Git ignores the archive. The install script copies the engine into the extension and installs the built-in plugins. In `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `extension/`.

### Run a second copy or package a release

- `npm run side-by-side` creates `ReadKnit (<branch>)` in `dist/side-by-side/`. Load that folder unpacked alongside your regular installation.
- `npm run package` creates `dist/readknit-<version>.zip` with the engine, built-in plugins, license, and third-party notices.

### Run the tests

The Playwright tests serve saved pages from a checkout of [ReadKnit/rknit](https://github.com/ReadKnit/rknit) at `../rknit`. One test builds the `rknit` command from that checkout. Install Rust and put `epubcheck` on your `PATH` before running the suite.

```bash
npx playwright install chromium
npm test
```

Set `READKNIT_SCREENSHOTS=<dir>` to save screenshots during the test run.

### Change a built-in export format

Clone [ReadKnit/js-plugins](https://github.com/ReadKnit/js-plugins) alongside this repository and make your changes there. From `chrome-extension/`, run `npm run plugins` to copy the plugins into `extension/plugins/`.

For a format you only need locally, [load a custom plugin](#add-a-custom-export-format).

### Use a different engine release

Run `scripts/fetch_engine.sh` to install the version pinned in `package.json`. To try a specific release, pass its tag (`scripts/fetch_engine.sh v0.0.4`).

Make changes to the engine itself in [ReadKnit/rknit](https://github.com/ReadKnit/rknit).

## License

Released under the [MIT License](LICENSE).
