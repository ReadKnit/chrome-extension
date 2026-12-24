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

Try saving just the chapter on ownership from _The Rust Programming Language_.

1. Open [What Is Ownership?](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html) and click the ReadKnit icon in Chrome.
2. In **New Book**, wait for the scan to finish. Uncheck **Include referenced pages** and click **Deselect All**.
3. Select **4. Understanding Ownership**, **4.1. What is Ownership?** (the current page), **4.2. References and Borrowing**, and **4.3. The Slice Type**.
4. Confirm that the button says **Fetch 4 Pages**, then click it. You can close the popup while ReadKnit saves the book.
5. Open **Library** and search for `borrowing`. Select a result to jump to the highlighted passage.

<p align="center"><img src="art/toc-selection.png" width="480" alt="The New Book dialog shows the chapter overview and three sections on ownership selected out of 111 pages."></p>

### Choose your own pages

ReadKnit combines chapter lists, article lists, RSS and Atom feeds, and sitemaps into one list. Each page appears once. You can uncheck the current page. Select at least one page to enable **Fetch**. Use **Pick in Page** to select a group of links on the page. You can also paste extra URLs and drag pages into reading order.

Pages load in your existing Chrome session without opening extra tabs. That includes dynamically rendered articles and pages you’re signed in to read. Save only content you have permission to read and use.

ReadKnit works best on sites designed for reading. Interactive web apps may not work offline.

## Read and update your books

- **Jump to a chapter** using the lines along the left edge of the page. The bold line marks your current chapter. Shorter lines beneath the current chapter jump to headings. Hover over a chapter line and move onto its title to preview the headings below it. Choose a heading to jump there, then use Back to return to your previous position. Use the up and down arrows to read the previous or next chapter. Click the list icon to reveal all titles and use the chevrons to expand or collapse headings. Press Escape to collapse the list.
- **Browse** all your books in one list in **Library**. Jump between chapters offline or search the full text of every book at once. ReadKnit saves a small copy of the site icon with the book when available. Otherwise the sidebar shows a solid cover colored by site. Refetching an older book without an icon checks the site's `/favicon.ico`.
- **The title bar** stays visible when you open a book or change chapters until you scroll down. Scroll up or move the pointer to the top of the reader to bring it back. To keep it visible, turn off **Automatically hide the title bar** in **Settings → Reading**.
- **Customize** the theme, font, column width, and text zoom in **Reading Tools**, or add your own CSS. The sidebar, toolbar, settings, and New Book popup share the page palette. Browser light or dark mode adjusts their brightness slightly. Choose **Match System** to follow the browser throughout.
- **Choose a typeface** from Inter, Serif, and Literata. Code uses Source Code Pro regardless of the reading font. Inter, Literata, and Source Code Pro are bundled offline under the SIL Open Font License 1.1 with their notices in `reader-assets/`.
- **Read code** with syntax highlighting for supported language tags. Use the controls above a listing to wrap long lines or copy the original code.
- **Read equations** offline. The preview displays MathML and typesets common TeX delimiters in prose, including `$…$`, `$$…$$`, `\(…\)` and `\[…\]`.
- **Sort tables** by selecting a column heading. Select it twice for descending order and a third time to restore the original order. Sorting is available for regular tables with one header row and affects only the current preview.
- **Listen** with **Speak**. While playing or paused, hover over a paragraph and click **Read from here** to jump to it. Click the voice name or speed in the toolbar to choose a local voice or adjust the speed.
- **Schedule checks** in **Settings → Content Updates**. Expand a book’s new-page count to see page titles or URLs. Choose **Refetch** for one book or **Refetch all** for multiple books. Visiting the tab clears its notification count. The previews and Library badges stay available until you refetch.

Hover over a book and click **…** to export, move, or delete it. Choose **Move to…** to pick an existing collection or create one. Each book belongs to at most one collection. Choose **Top level** to take it out. Empty collections stay in the sidebar so you can drag books back into them. To remove an empty collection, click **…** and choose **Remove Collection**.

To move several books together, select their checkboxes and click the folder arrow between export and delete at the bottom of the sidebar. You can also drag any selected book to move the whole selection in sidebar order. Dragging an unselected book moves only that book.

Click a collection heading to collapse or expand it. Double-click the heading to rename it, then press Enter to save or Escape to cancel. Drag a heading above or below another heading to reorder collections. This order is saved independently of book sorting. Top-level books always appear after collections.

Right-click a collection or click **…** to rename, export, or remove it. **Ungroup Books** keeps the books at the top level. **Delete Books…** asks for confirmation before deleting the collection and all its books. These actions work even when the collection is collapsed.

Drag a book onto a collection heading to add it to the end, or drop it above or below another book to set its position in that collection. To take a book out of a collection, drag it to **Move to top level** at the bottom of the list. Dropping beside a book turns off sorting. Sorting applies within each collection. Click the clock (date added) or A–Z icon (title) at the bottom left of the sidebar to cycle through ascending, descending and off. When both are active, the last one you clicked sorts first and the other breaks ties. Turn both off to return to your custom order.

After installation, the Library offers *The Living Coast* as an optional sample. The tour starts when you open your first book, whether you use the sample or save pages yourself. The seven tips cover Settings, Reading Tools, Speak, the table of contents, book menus and selection, bulk actions, and sorting. Use the arrows to go back or skip a tip. If you have at least three books when you create your first collection, the tour demonstrates how to drag a book into it. The animation leaves your books in place. Choose **×** or press Escape to dismiss the tour and turn off future tips.

If a book has missing pages or images, choose **Retry Missing** to try downloading them again. **Dismiss** hides the warning until you reopen the book. **Don't show again** hides future missing-item warnings for that book.

## Export formats

Select one or more books and choose any combination of the ten built-in formats. ReadKnit bundles multiple books, formats, or files into a single ZIP and remembers your format choices for next time.

<p align="center"><img src="art/export-formats.png" width="880" alt="The Export dialog shows EPUB, GitHub Markdown, and an Obsidian or Foam vault selected for one ZIP download."></p>

| Format                       | What you get                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **EPUB**                     | An EPUB 3 book with a cover, table of contents, styles, and MathML.                                        |
| **GitHub Markdown**          | One Markdown file per section, with links between files, local images, and a `README.md` index.            |
| **Sections JSONL**           | One JSON record per section with plain text, XHTML, and metadata.                                          |
| **Embedding Chunks**         | Passages sized to a token budget, with citations and image descriptions in `.chunks.jsonl`.                |
| **Obsidian / Foam Vault**    | Markdown notes with YAML front matter, an index, wiki links to headings, and embedded images.              |
| **TextPack**                 | A `.textpack` archive containing Markdown, metadata, and assets for apps such as Bear, Ulysses, and Craft. |
| **Logseq Outliner**          | Markdown pages with namespaces, page properties, and nested outline blocks.                                |
| **Roam Research**            | An importable `.roam.json` graph with nested blocks and block references.                                  |
| **Notion Import**            | A ZIP with nested subpages, a `Chapters.csv` database, and TeX equations.                                  |
| **Google Docs & Confluence** | A single HTML file with embedded images and a table of contents.                                           |

### Add a custom export format

Load a local `.js` file in **Settings → Plugins**. You can try the [AsciiDoc example](examples/asciidoc.js).

To contribute a new format or improve an existing one, see the [ReadKnit plugin documentation](https://github.com/ReadKnit/js-plugins#change-a-format).

All export plugins run in isolated JavaScript sandboxes without network or Chrome API access. In **Settings → Plugins**, choose **Check for Updates** to check the built-in formats. The package badge marks a built-in plugin. Opening **Plugins** clears its notification. Available updates stay beside the plugin names until installed. Hover over or focus the download button for a summary and a link to the collection release notes. Click it to update that format, or choose **Update all** to install every available update.

## Connect an AI assistant

Books always stay in Chrome. On macOS and Linux, you can let local MCP clients list, search and read shared books, including pages saved while signed in. The extension sends only requested results. It never moves books or shares the database file.

Open **Settings → MCP**. Chrome checks whether it can reach [rknit](https://github.com/ReadKnit/rknit) without sharing any books. If you see the setup walkthrough, run the two Terminal commands shown there and click **Check again**. The first installs or updates `rknit`. The second registers the extension with Chrome. Repeat registration if the extension ID or the path to `rknit` changes.

Turn on sharing with the switch beside **MCP**. All books are shared the first time. Disabling sharing stops new reads and remembers your selection. Previously returned results remain with the client.

1. **Select books.** Use the Library checkbox for all current and future books, or choose individual books and collections. Fully checked collections include future additions. Uncheck any member to keep new additions private. Changes apply immediately. Under **Allowed tools**, uncheck any tool to block its calls for all local clients. Clients may still display disabled tools.
2. **Connect your assistant.** Choose Claude, Codex, Gemini, Grok, Cursor or **Other** for a local stdio client. For Claude and Codex, choose the app or configuration method. Follow the displayed instructions once, then expand **Check the connection**. ReadKnit remembers your choice in this Chrome profile. The picker changes the instructions only. Sharing permissions apply to all connected clients. Keep Chrome running and sharing enabled. Updated hosts remember the first shared profile for `rknit mcp --chrome`. Other profiles include their ID in the generated instructions.
3. **Try asking your assistant.** Ask “Which books can you see in my ReadKnit library?” (`list_documents`), then “Show me the newest book’s table of contents” (`get_document`) and “Summarize its first section” (`read_section`). To look across books, ask “Which chapters mention climate change?” (`search`).

Use the same `rknit` executable for registration and your assistant. When the host confirms collection support, Settings also shows `list_collections`. Use an exact name from its results as the optional `collection` argument to `list_documents` or `search`. The crates.io 0.0.5 CLI provides the four basic tools and can ignore collection filters. **Use the sharing checkboxes to restrict access.**

If an earlier version moved books to a local SQLite file, they remain there. Stop older MCP servers and replace their file-based configuration to use the browser library.

## Development

ReadKnit uses Manifest V3 and plain ES modules. Install Git, Node.js 22 or later, npm, Bash, curl and tar.

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
```

Choose exactly one engine source when you run the installer.

| Command | Engine source |
| --- | --- |
| `scripts/fetch_engine.sh --local PATH` | Build a local [rknit](https://github.com/ReadKnit/rknit) working tree, including uncommitted changes. Relative paths start in the directory where you run the command. |
| `scripts/fetch_engine.sh --commit SHA` | Fetch and verify a full 40-character [rknit commit SHA](https://github.com/ReadKnit/rknit/commits/main/) and build it in a temporary checkout. |
| `scripts/fetch_engine.sh --public` | Download the prebuilt WASM archive from the [latest public release](https://github.com/ReadKnit/rknit/releases/latest) and verify its SHA-256 checksum. No Rust toolchain is needed. |

The installer checks the functions and library methods used by the worker, including `discoverPages()`, `Library.section()` and `Library.asset()`. An incompatible engine stops installation before replacing the existing files.

For `--local` and `--commit`, first install Rust and LLVM with WebAssembly support. Match the `wasm-bindgen-cli` version to the engine’s `Cargo.lock`. For example, for an engine using `wasm-bindgen` 0.2.130, run

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo install cargo-about --version 0.8.4 --locked
```

The installer checks the engine and installs the extension dependencies. In `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `extension/`. To switch engines, rerun the installer with the desired source and reload the extension.

To replay onboarding in an unpacked build, choose **Settings → Debugging → Reset new user experience**. The Library opens and first-use tips are reset. Your books, collections, and reading preferences stay intact.

To test update notices in an unpacked build, open **Settings → Debugging → Plugin updates**. Select any combination of built-in plugins or choose **All built-in plugins**, then click **Simulate update** or **Simulate updates**. Try the actions in **Plugins** without downloading or installing anything. Choose **End simulation** or reload the Library tab to see real updates again.

Under **Debugging → Content updates**, choose books and a page count for each, then click **Simulate new pages**. An empty Library uses sample books. Open **Content Updates** to preview the pages and try refetching without changing the Library. Choose **End content simulation** or reload the tab to return to live notices.

### Run a second copy or package a release

- `npm run side-by-side` creates `ReadKnit (<branch>)` in `dist/side-by-side/`. Load that folder unpacked alongside your regular installation.
- `npm run package` creates `dist/readknit-<version>.zip` with the engine, built-in plugins, license and third-party notices. Keep the adjacent `.build.json` with your test results. It records the ZIP checksum, input hashes and available source revisions.
- For a release, start from a fresh, clean Git checkout. Install the engine and plugins, then run `npm run package -- --release`. This requires identifiable Git commits for the extension, engine and plugins. Run `npm run verify -- --release` after testing to check the archive and build inputs against the record. Rebuild and retest if they change.

### Run the tests

The Playwright tests serve saved pages from a checkout of [ReadKnit/rknit](https://github.com/ReadKnit/rknit) at `../rknit`. One test builds the `rknit` command from that checkout. Install Rust and put `epubcheck` on your `PATH` before running the suite.

```bash
npx playwright install chromium
npm test
```

Set `READKNIT_SCREENSHOTS=<dir>` to save screenshots. To exercise a packaged build, set `READKNIT_EXTENSION_DIR` to the unzipped directory containing `manifest.json`. Browser tests load that directory. Unit tests use the installed sources. Set `READKNIT_CHROME` to a Chrome for Testing executable to use a specific browser version.

On macOS or Linux, run `npm run test:released-cli` to check the installed `rknit` in a separate test profile. Set `READKNIT_RELEASE_CLI` to select a specific binary. This compares the assistant's tools with Settings and verifies that changing the sharing selection and disconnecting take effect.

Set `READKNIT_PREVIOUS_DIR` to the unzipped previous release and run `npm run test:upgrade`. This saves a book in a temporary profile, upgrades in place, then checks offline reading, preferences, search and highlighting.

## License

Released under the [MIT License](LICENSE).
