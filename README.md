<p align="center"><img src="extension/icons/icon128.png" width="96" alt="ReadKnit"></p>

# ReadKnit for Chrome

Make books from web pages in Chrome. ReadKnit finds a site's table of contents, fetches its pages as you see them, and keeps them as books. It exports them to Reading (`EPUB`, `GitHub Markdown`), Embedding (`JSONL`, `Embedding Chunks`), PKB (`Obsidian / Foam`, `TextPack`, `Logseq`, `Roam Research`), and Cloud Doc (`Notion`, `Google Docs & Confluence HTML`) formats, and to the formats of the plugins you add. Exports are saved individually or bundled into one `.zip`.

- **The popup** is New Book.
  - The first time it opens, it explains how a book is made. It reads the page only after the user agrees.
  - The book is the open page, which is always one of its pages, plus the pages it links to.
  - New Book offers the lists of pages it found for the page. The pages of the chosen list are listed under the page itself. Each page can be selected or deselected and dragged to another position in the book. Pages can be added above or below any page, either by typing their URLs or by picking them in the page (click the part of the page that links to them).
  - Below the list are three controls: whether to add the pages that those pages link to, how many downloads run at once (6 by default; the last value set is kept), and Fetch, which starts the fetch and brings it into view.
  - An info mark beside each control explains the control when the pointer is over it.
  - The fetches in progress are listed below the controls.
- **The library page** shows the books grouped by the site they came from. The field above the list searches them, and the foot of the sidebar sorts them.
  - Each book has a menu: go to its source, refetch, export, details, watch its source for new pages, custom CSS, delete. A right-click on the book's preview opens the same menu.
  - A double-click on a book's title, in its row or in its bar, renames it.
  - A book's view has a preview with reading tools. Its chapters are in a list that opens from the foot under the preview, where a line shows how far the chapter is read. Each chapter shows its reading time under its title.
  - Speak reads the book aloud with the computer's own voices, chapter after chapter.
  - The view also has Refetch and Retry Missing.
  - Export is on a book's cover in the sidebar and in its menu. It exports that book, whichever book is shown. The formats are chosen each time, starting from the last choice. A click on a cover selects the book, and the selected books are exported together as one .zip.
  - Settings has three panes: MCP (an assistant's access to the books), Content Updates (how often sources are checked for new pages, muted sites, and each site's CSS), and Plugins. Settings also opens from the library when no book is chosen, including the first time.
- **Plugins** write every export format. Each plugin is a script that ReadKnit runs in a sandbox.
  - In the sandbox, a plugin receives the following as data: the book it exports, the book's CSS and cover from the extension, the values the user set for the options the plugin declares, and the approved assets. It can access nothing else: not the web, the library or the extension.
  - ReadKnit's ten formats are plugins that ship with the extension. Settings → Plugins lists them as built in, and each can be enabled or disabled.
  - ReadKnit checks [their repository](https://github.com/ReadKnit/js-plugins) for a later version once a day, and on request from Settings → Plugins. When there is one, Settings shows it with what it changes. It is installed when the user chooses Update.
  - A plugin specifies which of Export's groups lists its format. It declares the options that Export shows for it: numbers, text, switches, a tokenizer.
  - Other plugins are added in Settings → Plugins from files. Each is listed with its icon, name, version and description, and can be enabled, disabled or removed.
  - A plugin that depends on assets (a word list, a model's data) requests them when it is added. The user approves each asset, enters a URL where the plugin asks for one, or picks one from a page's links. The assets are downloaded once and stored.
  - [PLUGINS.md](PLUGINS.md) describes what the extension provides to a plugin and how to write one. [examples/asciidoc.js](examples/asciidoc.js) is an example plugin to add.
- **The library** is stored in the browser, where only the extension can access it, or shared with ReadKnit on the computer (Settings → MCP).
  - A shared library is the library file that the Mac app and `rknit` use, so a book fetched by any of them is available in all of them.
  - Sharing requires `rknit` to be installed (`cargo install rknit`) and one terminal command that lets the browser run it for the extension. Settings shows both commands. When sharing is turned on, the browser's books are moved into the shared library.
  - An assistant then works on the books through `rknit mcp`, the engine's MCP server. Settings shows the command that the assistant's client runs, with the shared library file.

Fetching opens no tab or window, and continues while the popup is closed. Every download carries your cookies for the site, as your browser's requests would, so a page behind a sign-in is downloaded as you see it.

The extension is Manifest V3 and uses plain modules with no build step. The engine, [ReadKnit](https://github.com/ReadKnit/rknit), runs as WebAssembly (the npm package `rknit-wasm`, from one of its releases) in workers of an offscreen document. It stores its library in the browser or, when shared in Settings, in the library file of ReadKnit on the computer. [CONTEXT.md](CONTEXT.md) describes how the parts work together.

## Try it

Install the engine, then load `extension` unpacked in `chrome://extensions` (developer mode). Chrome 134 or later is required.

```bash
scripts/fetch_engine.sh
```

The script uses the GitHub CLI to download `rknit-wasm` from the release named in `package.json`. It then runs `npm install`, which does two things:

- It copies the engine into `extension/engine/generated`.
- It installs the plugins that ship with the extension into `extension/plugins`. This step is `scripts/fetch_plugins.sh`, which copies them from a [js-plugins](https://github.com/ReadKnit/js-plugins) checkout beside this folder, or downloads them if there is none. Run `npm run plugins` after a change to the plugins.

`scripts/fetch_engine.sh v0.2.0` moves the extension to another release. Commit `package.json` and `package-lock.json` afterwards.

To try a development version alongside the ReadKnit you use, copy it into `dist/side-by-side` as a separate extension named "ReadKnit (<branch>)", and load that folder unpacked. Chrome treats it as a separate extension with its own ID, library and settings. Run the command again after a change, then reload the extension in `chrome://extensions`.

```bash
npm run side-by-side
```

## Tests

The tests load the extension in Playwright's Chromium and drive it as a user would. A local server serves the handbook that the engine's tests read (`fixtures/handbook` of rknit, checked out beside this folder) and a few pages specific to these tests (`tests/fixtures`). The exported EPUB is validated with EPUBCheck (`brew install epubcheck`).

```bash
npm test
```

`READKNIT_SCREENSHOTS=folder` saves screenshots of the screens to that folder.

## The Chrome Web Store

```bash
npm run package
```

This command writes `dist/readknit-<version>.zip`, the extension with its engine, ready to upload. The version is taken from the manifest. The listing also needs items that are not in this repository: screenshots (1280×800), a small promo tile (440×280), and the URL of the privacy policy, [PRIVACY.md](PRIVACY.md). The listing's form asks why the extension requests each permission:

| Permission | Why |
|---|---|
| `<all_urls>` (host) | The pages of any site the user makes a book from are downloaded with the user's cookies for that site |
| `scripting` | New Book reads the page the user is on as it is rendered, and Pick in Page lets the user click the part of the page that links to the pages they add |
| `offscreen` | The engine runs in workers of an offscreen document, and pages are rendered there, in frames, so fetching needs no tab |
| `declarativeNetRequestWithHostAccess` | A session rule lets the pages being fetched load in the offscreen document's frames. It applies only to the extension's own frames. The rule removes `X-Frame-Options` and `Content-Security-Policy` from the pages in those frames, and from nothing that a tab shows |
| `downloads` | Exports are saved to the user's downloads |
| `alarms` | A book's source is checked for new pages at the interval the user set, and ReadKnit's plugins are checked for a later version once a day, while no page of the extension is open |
| `storage` | Stores the settings, the plugins the user added and the sources of their assets, the values the user set for each plugin's options, the result of the last check of ReadKnit's plugins, and the pages each book's source listed when it was last checked |
| `nativeMessaging` | A library shared with ReadKnit on the computer is read and written through `rknit`. The browser runs `rknit` for the extension once the user has installed it (`rknit share`) and turned sharing on in Settings. Nothing is run until then |
| `tts` | Speak reads a book aloud with the computer's voices, including Chrome's own natural voices |

Plugins need no permission:

- The plugins that ship with ReadKnit are in the package.
- A later version of them is downloaded, as text, from their public repository when the user chooses Update in Settings, after reading what it changes.
- The user adds any other plugin from a file.
- Every plugin runs only in the sandbox.
- The assets a plugin depends on are downloaded only when the user approves them, using the host permissions the extension has for the pages it reads. They are passed to the plugin as data.

A plugin runs in a sandboxed page (`sandbox.html`, the manifest's `sandbox`). This is the only page whose policy allows `unsafe-eval`. It has no network access and no extension API.

## Layout

| File | Contents |
|---|---|
| `extension/background.js` | The service worker: starts the engine's offscreen document, saves exports, shows progress on the badge, watches the books' sources |
| `extension/engine.js`, `engine/` | The offscreen document and the workers the engine runs in |
| `extension/store.js`, `new-book.js`, `books.js`, `messages.js` | The library and its fetches; one New Book per tab; helpers the screens share about books; how the pages send requests to the engine |
| `extension/loading.js`, `rendering.js`, `rendered-page.js`, `clock.js` | How pages are downloaded and rendered |
| `extension/popup.*`, `picker.js` | New Book, and picking links in the page |
| `extension/library.*`, `book-view.js`, `dom.js`, `style.css`, `menu.js`, `icons.js`, `exports.js`, `export-form.js`, `zip.js`, `tokenizers.js`, `reading-tools.js`, `speech.js`, `cover.js` | The library page, its menus and bars, unified grouped exports, OPFS-cached runtime tokenizers, and Speak |
| `extension/shared-library.js` | The library shared with ReadKnit on the computer, accessed through the program the browser runs for the extension |
| `extension/settings.js`, `preferences.js` | Settings, each book's own settings (details, Custom CSS, watching its source), and where they are stored |
| `extension/plugins/`, `extension/plugins/library/` | The plugins that ship with ReadKnit (its ten formats) and the library they share. They are installed from [js-plugins](https://github.com/ReadKnit/js-plugins) by `scripts/fetch_plugins.sh` and are not committed here |
| `extension/plugins.js`, `plugin-repository.js`, `plugin-manifest.js`, `plugin-options.js`, `plugin-host.js`, `sandbox.html`, `sandbox.js` | The plugins, both ReadKnit's and added ones; checking for a later version of ReadKnit's plugins and installing it when the user asks; a plugin's manifest for the extension, and its options in Export; the sandbox the plugins run in |
| `examples/asciidoc.js` | An example plugin to add: AsciiDoc |
| `tests/` | The tests and their fixtures |
| `scripts/` | Scripts that install the engine, install the plugins, build the package for the store, and make the side-by-side copy |

## License

Released under the [MIT License](LICENSE). Third-party notices are in [NOTICE.md](NOTICE.md).
