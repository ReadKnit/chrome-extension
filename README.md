<p align="center"><img src="art/banner.png" width="880" alt="ReadKnit combines web pages into a book you can read offline, search, and export."></p>

# ReadKnit for Chrome

**Turn a website into a searchable offline book.** Save an entire documentation site, a tutorial series, or a few blog posts. ReadKnit finds the table of contents. You choose which pages to save and in what order.

Start reading as soon as the first page is saved. Search across your library and export books to your e-reader, note-taking app, or AI tools.

Your books stay in Chrome by default. No account, no analytics, no ReadKnit servers. [Privacy policy](PRIVACY.md)

[Install](#install) · [Saving a book](#saving-a-book) · [Export formats](#export-formats) · [Connect an AI assistant](#connect-an-ai-assistant) · [Contributing](#contributing)

<p align="center"><img src="art/demo.svg" width="880" alt="ReadKnit saves four pages of the Rust book, switches reading themes, highlights a search result, and exports the selected formats."></p>

The demo and screenshots feature [The Rust Programming Language](https://doc.rust-lang.org/book/), dual-licensed under MIT and Apache 2.0.

## Install

[Install ReadKnit from the Chrome Web Store](https://chromewebstore.google.com/detail/readknit/lolkopbghkjcggephkamfajofdjadogg) or [build it locally](CONTRIBUTIONS.md#build-locally). Both require Chrome 134 or later.

## Saving a book

ReadKnit builds a linked table of contents from the pages you select. In this example, the book includes only the ownership chapter and its three sections.

<p align="center"><img src="art/toc-selection.png" width="480" alt="The New Book dialog shows the chapter overview and three sections on ownership selected out of 111 pages."></p>

## Export formats

Export one or more books in any combination of ten built-in formats. ReadKnit bundles multiple files into a single ZIP and remembers your format choices for next time. If the filename is already taken, Chrome saves a new copy. The completion message shows the saved filename.

<p align="center"><img src="art/export-formats.png" width="880" alt="The Export dialog shows EPUB, GitHub Markdown, and an Obsidian or Foam vault selected for one ZIP download."></p>

### Add a custom export format

In **Settings → Plugins**, load a local `.js` file such as the [AsciiDoc example](examples/asciidoc.js).

To contribute a new format or improve an existing one, see the [ReadKnit plugin documentation](https://github.com/ReadKnit/js-plugins#change-a-format).

## Connect an AI assistant

On macOS and Linux, open **Settings → MCP** to connect an AI assistant through [rknit](https://github.com/ReadKnit/rknit). Choose which books your assistant can access and which tools it can use.

## Contributing

See the [contributor guide](CONTRIBUTIONS.md) for build instructions, tests, and packaging.

## License

Released under the [MIT License](LICENSE).
