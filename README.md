<p align="center"><img src="art/banner.png" width="880" alt="ReadKnit turns a website into an offline book."></p>

# ReadKnit for Chrome

Save a documentation site, a tutorial series, or just the chapters you need. ReadKnit makes them searchable offline and remembers where you left off in each book. Your library stays in Chrome by default. No account required.

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/readknit/lolkopbghkjcggephkamfajofdjadogg)** or [install from source](CONTRIBUTIONS.md#build-locally). Requires Chrome 134 or later.

<p align="left"><img src="art/demo.svg" width="880" alt="Walkthrough of saving the Night Sky Field Guide, finding a passage, organizing the Astronomy collection and exporting the book."></p>

## Save a book

Click **ReadKnit** in the Chrome toolbar to see the table of contents. Uncheck pages you want to skip and drag chapters into reading order. Choose **Add to Library**, **Download As**, or **Both**.

<p align="left"><img src="art/toc-selection.png" width="880" alt="All ten pages are selected as Finding True North moves up in the table of contents."></p>

## Read and search offline

Start reading as soon as the first chapter is saved. In the top bar, choose **Single page** to read one chapter at a time or **Continuous** to scroll across chapters. Use the floating arrows to jump between them.

<p align="left"><img src="art/chapter-navigation.png" width="880" alt="On macOS, hold ⌘ to reveal the chapter shortcuts. Press ⌘← or ⌘→ to jump to the previous or next chapter."></p>

Press **⌘K** on macOS or **Ctrl+K** on Windows and Linux to open **Quick access**. Reopen a recent page or search your whole library. Use **↑** and **↓** to choose a match, then press **Enter** to [open the highlighted passage](art/reader-search.png).

<p align="left"><img src="art/quick-access.png" width="880" alt="A search for meteor finds three chapters, with Meteor Showers selected."></p>

## Organize your library

Turn on **Rearrange** at the bottom of the sidebar. Select related books, click the folder-plus button, and name your collection. Drag books into it or reorder them whenever you like.

<p align="left"><img src="art/selection-actions.png" width="880" alt="Four books from a flat list now sit together in the Astronomy collection."></p>

Right-click a book and choose **Refresh from Source** to download the latest content. Choose **New Page Alerts** to set how often ReadKnit checks for new pages.

## Export and share

Right-click a book and choose **Export Selection**. Pick any combination of ten formats. ReadKnit bundles multiple files into one ZIP.

<p align="left"><img src="art/export-formats.png" width="880" alt="EPUB, GitHub Markdown and an Obsidian or Foam vault selected for a single download."></p>

Browse the [export plugins](https://github.com/ReadKnit/js-plugins) or load a custom format like the [AsciiDoc example](examples/asciidoc.js) in **Settings → Plugins**.

## Connect an AI assistant

On macOS and Linux, choose either [Homebrew](https://github.com/ReadKnit/homebrew-tap) or Cargo to install the `rknit` CLI and MCP server.

**Homebrew**

```bash
brew tap readknit/tap
brew trust --formula readknit/tap/rknit
brew install readknit/tap/rknit
```

Skip the trust command if your version of Homebrew doesn’t support it. To update, run `brew upgrade rknit`.

**Cargo**

With Rust and a C compiler installed, run `cargo install rknit`.

Open **Settings → MCP** and copy the registration command for your extension ID. Check the connection, then choose which books to share with your assistant. See the [CLI guide](https://github.com/ReadKnit/rknit) for more details.

---

[Contributing](CONTRIBUTIONS.md) · [Privacy policy](PRIVACY.md) · [MIT License](LICENSE)
