# How ReadKnit for Chrome works

This is the ReadKnit engine ([rknit](https://github.com/ReadKnit/rknit), whose CONTEXT.md describes the engine and what a client does) packaged as a Chrome extension: Manifest V3, plain modules, no build step. The README lists what the extension does, its permissions and its files. This document describes how the parts work together, for anyone who changes them.

The extension requires Chrome 134 or later (`minimum_chrome_version`), because the screens and Speak use `chrome.tts.onVoicesChanged` (124) and a dialog's `closedby` (134). Raise the minimum version when the screens start to use a newer feature.

## The engine, and fetching

Fetching does not need any page of the extension to be open.

- **The service worker** (`background.js`):
  - It starts the engine's offscreen document (`engine.html`, reasons `WORKERS` and `DOM_SCRAPING`) when a page requests it.
  - It runs ReadKnit on the computer for a library that is shared with it.
  - A session rule lets sites' pages load in the frames of that document only. The rule removes their `X-Frame-Options` and `Content-Security-Policy` headers and sets `Cross-Origin-Embedder-Policy: credentialless`.
  - It saves exports through `chrome.downloads`, which the offscreen document does not have.
  - It shows the progress of the fetches on the button's badge.
- **The engine** (`engine.js`) runs in workers (`engine/worker.js`). `engine/bridge.js` passes the workers' calls through shared memory, which is why the extension's pages are cross-origin isolated.
  - One worker keeps the library. One finds tables of contents. Each fetch in progress reads its pages in its own worker, which has no library.
  - As a result, the library can be read, previewed and edited while a fetch downloads. Cancel stops a fetch immediately by terminating its worker.
  - `store.js` is the library and its fetches (`BookFetch`, `BookRefetch`, as in the Mac app).
  - `new-book.js` keeps one New Book per tab until the tab closes, so the popup can close while the user picks links.
  - Fetches run in parallel, each reading in its own worker. The library's worker stores what each fetch reads.
  - A new book is in the library while it is being fetched. The fetch's worker returns the book as read so far at these points: when its first page has been read, each time another eighth of its pages has been read (after every page, for a book with few pages), and when all pages have been read. The fetch stores each of these snapshots. If several snapshots arrive while one is being stored, only the latest is stored. At the end, the complete read replaces the snapshot.
  - The pages of a new book that have not been read yet are missing (`The fetch stopped before reading it`). They stay missing if the fetch is cancelled. While the fetch continues, the book's chapters mark them as not read yet. The book's row in the library and the popup show the fetch's progress, and the popup opens the book.
  - A book that is fetched again stays unchanged until its read is complete.
  - Progress counts only the pages the engine has announced, batch by batch, and never decreases. Changes are reported at most every 100 ms.
  - The extension's pages send requests to the engine through `messages.js`. Requests are handled in the order they were sent. The exception is the preview, which a plugin lays out. It is requested separately (`engineApart`), so no other request waits for it. A book's view lays out one preview at a time.
  - The engine and the service worker accept requests only from the extension's own pages (`isOwn`). The scripts that the extension runs in web pages cannot send requests.
- **Loading a page** (`loading.js`) is a `fetch` with the user's cookies. The host permissions send even `SameSite=Strict` cookies.
  - An HTML page is then loaded again in a sandboxed frame of the offscreen document (`rendering.js`) so that its scripts run. `rendered-page.js` sends the page back once nothing in it has changed for 800 ms. The limits are 15 s to load and 20 s to settle. After 45 s, the page is read as the server sent it.
  - The frame only reports when the page loaded and when it changed. The waits are timed in a worker (`clock.js`), because Chrome throttles the timers of a hidden page, and the offscreen document and its frames are always hidden.
  - A fixed number of downloads run in parallel, regardless of how many fetches they belong to. The fetches take turns.
  - No tab or window is opened.
  - The number of parallel downloads is the value of New Book's field (`downloadsAtATime`). It is stored in the extension's `localStorage`, which the engine's document also reads. It is 6 until the user sets it, which is the number of requests a browser sends to one site at a time.
  - A failure reports the HTTP status and the wait that its `Retry-After` header requested. The engine then decides what to do. It waits, and tells the loader to hold the downloads it has queued for that site (`hold`). For a site that keeps refusing, it tells the loader to drop them.
- **The first time** New Book opens, it explains how a book is made: the page is read, the chosen pages are requested from its site as the browser requests them, signed in where the user is, the books are stored in the browser, and nothing is sent to anyone. It waits for Agree and Continue (`agreedToHowItWorks`, in the extension's storage) before it reads the page or sends any request to its site. The Chrome Web Store requires this to be stated in the extension itself, and agreed to.
- **Export** shows, under the formats written for a model, when a book's site reserved its pages from AI training or data mining. The engine requested this information when the book was fetched, and the book stores the answer (`reserved`, in its summary), so Export sends no request. Export does not withhold anything.
- **Watching sources** uses one alarm, set for the first check that is due.
  - A book's source is checked once its interval has passed since the book was last fetched or checked. So "every day" means 11 PM for a book fetched at 11 PM.
  - The engine finds the pages again as Refetch does, without reading any of them (`newPages`, the engine's `pagesAgain`). The pages that the book does not have are stored in the extension's storage (`watched`) for the library to show.
  - Nothing is checked while no interval is set.
  - A check triggered by the alarm is a check that no user requested (`pagesUnasked`). In such a check, a source is not requested if the site's `robots.txt` disallows its listing page for automated clients, and the book shows the reason. Check Now does request it.
- **Debugging** (`debugging.js`): a copy that is loaded unpacked has Settings → Debugging. Such a copy is recognized by its manifest having no `update_url`, which the store adds. In this pane, compliance with `robots.txt`, and compliance with a site's waits and refusals, can each be switched off. Every loader passes the setting to the engine (`courtesy`). A copy from the store has neither the pane nor the setting.
- **The shared library** (`shared-library.js`, Settings → MCP): the books are stored in the browser, in the engine's library. Once the user shares the library, they are stored in the library file of ReadKnit on the computer, the same file that the Mac app and `rknit` use.
  - The browser runs `rknit browser-host` for the extension through native messaging. `rknit share --extension ID` installs it. rknit's CONTEXT.md, *The browser's host*, describes the protocol.
  - Settings → MCP shows that command with the extension's id. It shows it after the command that installs `rknit` with cargo, `cargo install rknit`.
  - Once the library is shared, Settings → MCP also shows the command that an assistant's MCP client runs on the shared library, `rknit --library FILE mcp`. `FILE` is the file that the host reports it serves (`library`), because the client may not find the same file by itself.
  - `SharedLibrary` has the same interface as an `Engine` and is used instead of the library's engine (`store.js` `engine`). It sends library operations to the host (`documents`, `outline`, `search`, `updateDetails`, `deleteDocument`, `document`, `store`, `storeMissingRead`). For an export, it has the engine write the document that the host returns (`exportPluginOf`, `exportPluginsOf`). It passes everything else to the engine. So pages are read in the extension, with the user's session, and plugins run in the extension, whichever library is in use.
  - The offscreen document has no native messaging. The service worker therefore owns the host's port and forwards each message in both directions, for as long as the engine keeps its own port to the service worker open (`library-host`). If the host has exited, it is started again for the next request. A request that was pending when it exited fails with the reason and the command to run.
  - Sharing (`Store.share`) moves the browser's books into the shared library, oldest first, so that they keep their order. Each book is then deleted from the browser's library. Each book's own settings move with it to its new id (`preferences.js` `libraryShared`). The same id refers to one book in the browser's library and to another book in the shared one, so the settings of the books in the library that is not in use are stored separately (`otherLibraryBookPreferences`).
  - When sharing is turned off, the books stay in the shared library, and the browser's own library is used again.
  - Sharing cannot be turned on or off while a book is being fetched.
  - The library in use is recorded in the extension's storage (`libraryShared`). The service worker reads it when it starts the engine's document (`engine.html?library=shared`).
  - Other clients also use a shared library, so the library page requests the books again when its window regains focus.

## The pages

- **The popup** (`popup.html`, `popup.js`, `picker.js`) is New Book for the page it was opened on.
  - The book's pages are one list (`new-book.js`). The page itself comes first, unless the chosen list already contains it, and it always stays checked. The pages of the chosen list follow.
  - A row can be dragged to another position, or moved with Alt and an arrow key. Pages can be added above or below a row, either typed or picked in the page. If the list already contains an added page, that page is checked where it is instead of being added.
  - The book stores how its pages were found (`source`):
    - The list, which is found again in the page, with the page itself included among its pages (`includes_address`).
    - The pages in the order the user arranged them, including the added ones, if the user arranged or added any (`arranged`). Refetch and watching then add the pages that the list has gained since, after them.
    - The pages themselves (`links`), if none of a list's pages are kept.
  - Each control has an `info` mark beside it (`dom.js`) that explains the control. The explanation is shown when the mark is pointed at or focused.
  - Opened as a page, `popup.html?tab=ID` works on that tab. The tests drive the popup this way.
- **The library page** (`library.js`) owns the books and the operations on them.
  - The view of one book at a time is a `BookView` (`book-view.js`). It has the book's bar, its status lines, and the preview of a chapter as the enabled EPUB plugin lays it out (`store.js` `preview`: the files the plugin writes, with its chapters in the order of its package's spine). Each chapter is shown in a new `srcdoc` frame.
  - A link in the preview is never followed inside the frame. It leads to a place in the chapter, to another chapter, or to a new tab.
  - Each chapter opened, and each place a link leads to, is an entry in the tab's history (`?book=&chapter=`, with the reader's position). So the book's Back and Forward, the browser's Back and Forward, and a reload all agree.
- **What the user sets** is in the extension's storage (`preferences.js`): each book's Custom CSS and watch interval, the default interval, the muted sites, and each site's CSS.
  - A site is a source's host without `www.`. A site's setting also applies to its subdomains.
  - The page resolves a book's CSS (the book's own, otherwise its site's) and passes it to the engine with each preview and export.
  - Reading Tools (`reading-tools.js`) are the reader's own settings. They are stored in the page's `localStorage` and never affect an export.
- **Speak** (`speech.js`) reads the chapter shown with `chrome.tts`, one sentence at a time (`Intl.Segmenter`). It starts from the first paragraph in view and marks the paragraph being read in the preview.
  - When the chapter has been read, the view opens the next chapter, and Speak continues from the top of that chapter once it is shown.
  - Only voices that are not `remote` are offered, because Chrome's online voices send the text to Google.
  - Chrome's own natural voices ("Google … (Natural)", from extension `gjjabgpgjpampikjhjpfhneeoapjbjaf`) run on the computer and are listed first. Chrome lists them only after Reading mode has been opened since Chrome started. The voice list states this while they are missing. They are listed by `chrome.tts`, not by `speechSynthesis`.
  - Pause cancels the current utterance, and Read Aloud speaks that sentence again. Each utterance carries a turn, so the `end` and `error` events that a cancelled utterance still fires have no effect.
  - The voice and speed are stored in `localStorage`.
- **Exports** (`exports.js`, `export-form.js`, `tokenizers.js`): Export is on each book's cover in the library (shown when the row is pointed at) and in the book's menu.
  - The formats are chosen each time, in a dialog in the middle of the window. The dialog is one list of groups. It shows the last choice (stored in `localStorage`) and exports it.
  - The book shown stays shown, whichever book is exported. The library page performs the export (`LibraryPage.export`, `exportPicked`) and reports it in its status area.
  - A click on a cover selects its book. So do Command-click, Shift-click, Space, and Shift with the arrow keys on the rows. Command-A anywhere on the page outside a field, Select All Books in the foot, and Select All in the bar select all books. Escape deselects all.
  - While books are selected, no cover shows Export. A bar above the sidebar's foot shows how many are selected. Export Selection in that bar exports them in the chosen formats. Each book is exported as it is when saved alone, and all are put together in one zip (`store.js` `exportBooks`, `zip.js`: the files are stored, not compressed again). The zip is saved with its type, `application/zip`, which Chrome uses to name a download.
  - A book that cannot be exported is left out of the zip, and the others are saved. The status area states which books were left out and why, and those books stay selected.
  - A single file is saved unchanged, and several files are saved as one `.zip`.
  - Under a format, while it is chosen, are the options that its plugin's manifest declares (`plugin-options.js`), with the values last set for it.
  - An option that is a tokenizer (as in Embedding Chunks) is listed and located by the extension (`tokenizers.js`: its presets, and where the tokenizer of a model or of a URL is downloaded from). A tokenizer is downloaded once into OPFS. Before it is stored, it is checked by the chunks plugin that ReadKnit provides, which counts with it (`store.js` `countsWith`).

## Plugins

A plugin is a renderer defined by a script that follows the engine's contract ([rknit/plugins](https://github.com/ReadKnit/rknit/blob/main/plugins/README.md)). The contract has two parts:

- The plugin's metadata: id, name, description, icon, version, and the assets it depends on, for the user to approve.
- `render(document, capabilities, output)`, which writes the book, as the library stores it, to the output, using the approved assets.

Every format is written by a plugin ([PLUGINS.md](PLUGINS.md)). In addition, a script may export a manifest for this extension, `chrome` (`plugin-manifest.js`, which validates it). The manifest specifies the group in which Export lists the format, the label of the button that exports it alone, and the options the user sets for it. The manifest belongs to the extension and is not part of the engine's contract. The sandbox returns it with the metadata (`describedBy`). The engine validates the metadata, and the extension validates the manifest (`store.js` `plugin`).

- **Provided** (`plugin-repository.js`): ReadKnit's ten formats, each a plugin with its format's id, and the library they share (`readknit/<name>`). These are the scripts of [js-plugins](https://github.com/ReadKnit/js-plugins), listed in its `index.json`.
  - The extension ships with them (`extension/plugins`, installed by `scripts/fetch_plugins.sh`, not committed to this repository). It installs a later version from the repository only when the user chooses to.
  - The service worker has the engine check the repository once a day (an alarm), when the extension is installed or updated, and when Settings → Plugins requests it. On install or update, the previously downloaded update is discarded first, because a new version ships with its own plugins.
  - A check downloads no script. It requests from GitHub the commit that `main` points to and reads the index at that commit: its `version` and what each version changes (`changes`).
  - The result is stored in the extension's storage (`pluginsUpdate`): the version in use, and the later version if there is one, with its commit and the changes of that version and of the versions before it. Settings → Plugins shows it. The buttons that open Settings are marked while there is a later version (`markingUpdates`).
  - Update installs the whole commit that the check read: the index and every script it lists. Each plugin is read with that commit's library, in the same way that an added plugin is read. Only then are they stored in the origin private file system (`plugins-update/<commit>/`), where every page of the extension reads them, and the commit is recorded as the one in use (`plugins-update/current`). If a commit cannot be installed, the plugins in use remain.
  - Their metadata and manifests are read from the sandbox like those of any plugin, once per page for each revision.
  - They are the only writers of ReadKnit's formats, because the extension's engine has no exporter.
  - Each is enabled until the user turns it off in Settings → Plugins. The ids that are turned off are stored in the extension's storage (`pluginsOff`). A plugin that is turned off stays listed there so that it can be turned on again.
- **Added** plugins are stored in the extension's storage (`plugins.js`): each plugin's script, its metadata, its manifest, the URL each of its assets is downloaded from, and whether it is enabled.
  - Settings → Plugins adds them from files, one plugin per file. The sandbox reads the plugin's metadata, or reports that the script defines no plugin. The engine validates the metadata (`checkPluginMetadata`). It rejects a field that the contract does not have, an id that is not valid, and a URL that is neither https nor http on this computer.
  - An added plugin that has the id of a provided plugin replaces it, in Settings and in Export, while it is enabled.
  - A plugin that depends on assets is then shown to the user, each asset with what it is and where it comes from. The source is a URL that the metadata provides, a URL that the user types, or a link that the user picks from a page that the metadata names.
  - Once approved, the assets are downloaded and checked against their declared type (JSON that parses, text that is UTF-8). They are stored in the origin private file system (`plugin-assets/<plugin>/<asset>`). Only then is the plugin stored.
  - A plugin with an id that is already stored replaces the stored plugin and its assets. Removing a plugin also removes its assets.
  - A change takes effect immediately, as a tokenizer download does, and the Export pane lists the formats again.
- **Listed**: Settings → Plugins shows which plugins ReadKnit's own are (the ones the extension shipped with, or the revision installed from their repository), when they were last checked, and why they could not be updated. It has a button that checks now.
  - It then lists the provided plugins, marked as built in, followed by the added ones, each with its switch. An added plugin can also be removed there.
  - Export lists the formats of the enabled plugins (`plugins.js` `catalogOf`), each in the group that its plugin's manifest names (`exports.js` `EXPORT_GROUPS`). An added plugin that names no group is listed where the provided format with its id is, or otherwise under `Plugins`.
  - ReadKnit's formats are listed in the order of their index. An added plugin takes the position of the format it writes. Each format is shown as its plugin describes it, with its icon. Under it, while it is chosen, are the options its manifest declares.
  - The values set for the options are validated against each field when an export is requested (`plugin-manifest.js` `optionsOf`). They are stored in the extension's storage under the plugin's id (`pluginOptions`), and are removed when an added plugin is removed.
  - A plugin that is off, whether provided or added, is left out of Export. It stays chosen for when it is enabled again. Export shows the rest of the choice. When every plugin is off, Export states this and opens Settings → Plugins.
  - The preview is laid out by the enabled plugin that writes EPUB, or otherwise by the provided one, even if it is off (`plugins.js` `previewPlugin`).
- **Exported** (`store.js` `exportPlugins`):
  - The export of one plugin is saved as the plugin wrote it (`exportPlugin`). A single file is saved under the name the plugin gave it. Several files are zipped in a folder named after the book, and the zip is named after the book and the plugin.
  - The exports of several plugins are saved as one zip, laid out as the Rust clients bundle theirs (`exportPlugins`). Each export is in the folder of its group (`exports.js` `exportFolder`): a single file under the name the plugin gave it, several files in a folder named after the plugin's id. The zip's name ends in `-all-formats` when the plugins write every format that ReadKnit provides.
  - The offscreen document reads each plugin's assets, and downloads any asset that is not stored. The engine's worker renders. The engine passes the plugin the stored book and the capabilities for those assets.
  - While the worker renders, it requests the plugin's output from the offscreen document in the same way that it requests a page (`{kind: 'render'}`, `engine/bridge.js`), and sends the book and the assets with the request. It then performs the writes and zips on the engine's output.
  - The sandbox runs the plugin with the library. The offscreen document reads the library's scripts as ReadKnit provides them and passes them to the sandbox (`plugin-host.js`, `require("readknit/<name>")`).
  - The sandbox also receives the extension's own data for its plugins, passed with the book (`require("readknit-chrome")`, `store.js` `forPlugins`): the book's CSS, the cover the extension draws, and the plugin's own options as the user set them. An option that is a tokenizer is the tokenizer chosen, which is downloaded if it is not stored.
  - The plugin's output is returned as bytes, framed by a header that lists the paths (`encodeWrites`).
- **Run** in the sandbox (`sandbox.html`, `sandbox.js`). The sandbox is a page listed in the manifest's `sandbox`, in a hidden frame of the offscreen document (`plugin-host.js`).
  - It has an opaque origin and no extension API.
  - Its policy is `default-src 'none'`, so it has no network access and a request that a plugin makes fails. The policy allows `unsafe-eval`, which running a script requires, and workers from `blob:` URLs.
  - Each request (the metadata, a rendering) runs the script again in a new worker. The worker is terminated after 5 s for the metadata and after 60 s for a rendering. A plugin that never finishes therefore blocks neither the sandbox nor the engine.
  - `render` receives the book, `capabilities.downloader(id).download()` for each approved asset (it returns a copy of the asset's bytes; any other id throws), and an output that records `write(path, data)` and `zip(path, files)`. It may return a promise, which the worker waits for.

## Conventions of the screens

- Every icon in the book's bar and in the Speak bar, and the library's toggle, is a `toolButton` (`icons.js`: an icon named in `aria-label` and `title`) inside a `.tool-group` capsule. All are the same size.
  - The book's bar has, from its start: Back and Forward, then Refetch; the book's name in the middle, which becomes a field for renaming it on a double-click; then Speak and Reading Tools together, and Settings alone.
  - The book's menu opens with a right-click on its row or on its preview.
  - The reading tools open in a separate bar under the book's bar. Each setting (Theme, Font, Width, Size) is named before its capsule. The bar wraps where there is too little space.
  - Under the preview is a foot. It has a button for the chapter before the one shown and a button for the chapter after it. Between them is the chapters' button, in its capsule. It shows the chapter shown and opens the list of chapters above it. Beside it is the chapter's position in the book (`3 of 25`).
  - Along the top of the foot, a line shows how much of the chapter shown has been read. Its length is how far the chapter is scrolled, as a share of how far it can scroll. So none of the chapter is read at its top, whatever is in view, and all of it is read at its end.
  - In the preview, a chapter's byline is one line under its title. Each entry follows its icon: the author, the day the chapter was published, the reading time (its words at 238 a minute, at least one minute), and Source, a link to the page it was read from. The view puts the byline there instead of the source and credits lines that the EPUB plugin lays out (`book-view.js` `setByline`). An export keeps those lines.
  - The toggle is at the top of the sidebar while the sidebar is open, and at the start of the bar while it is folded. The sidebar slides as it folds.
- The colours, radii and typefaces are custom properties of `style.css`, for light and dark.
  - The icon's indigo (`--accent`, `--accent-solid`) is used for what is chosen and for controls that act. `--serif` is used for a book's name.
  - A checkbox that turns something on and off is an `input.switch`.
  - The library's search covers its books and is always visible. The library's foot sorts the books and shows how many there are.
  - A book whose source lists new pages shows this under its bar, with a button that fetches them. Its row shows the same.
- An element that opens over the page (the chapters) closes on a choice, a click elsewhere, or Escape. A click in the preview's frame never reaches the page, so the view closes the chapters and the menu on a mousedown in the frame.
- Settings' panes are tabs along its top. Content Updates is the first tab, and Settings opens on it.
  - Under its Advanced section, ReadKnit can be reset. Each action asks for confirmation once more before it runs:
    - Reset All Settings resets how sources are checked, the plugins' options, and what the pages keep in `localStorage`. The CSS, the books and the plugins stay.
    - Delete All Content deletes every book of the library in use, including a shared library's books, and the file of the browser's own library, whatever state it is in. `Store.deleteAll` stops the library's worker and deletes everything in the origin private file system except the plugins' files and the tokenizers.
    - Reset Everything does both, and also clears everything else the extension keeps: its storage, its files, and the sharing of the library. The engine's document is closed so that it starts fresh.
  - The page is reloaded after each action.
  - Every dialog (Settings, a book's own dialogs, Export's choice) is in the middle of the window. It closes on Cancel, Escape, or a click outside it, and keeps nothing that was changed in it.
  - The click outside is the dialog's `closedby="any"`: a press and release on the backdrop. So text that is selected in the dialog, with the pointer released outside it, leaves the dialog open.
- There is one menu per page (`menu.js`). A book's menu is the same wherever it opens (a right-click on its row or on its preview). Its items come from `LibraryPage.bookItems`. Selected text, links and images in the preview keep the browser's own menu.
- Under the bar, there is one line per item.
  - First is the library page's status area (`LibraryPage.refreshTasks`). It is the same whichever book is shown, and when none is shown. It has a line for each fetch in progress and for each export, in progress or finished. Each line starts with the book it concerns, or the number of books.
  - Then come the book's own lines: how its fetch went, what it lacks, and the new pages its source lists.
  - A line for something in progress states what it is. A line for something finished (a result, an error, a warning) can be dismissed until it changes.
- Chrome sets the body of an extension page to 75% of the root's 13px, so text that should be 13px sets that size explicitly.

## Tests

`npm test` loads the extension in Playwright's Chromium (1.59, Chromium 1217) and drives it as a user would. It uses a handbook written for the tests (`tests/fixtures`), served from a local server. The same server also acts as a second site (`other.test`, through Chromium's host resolver rules). On that site, the feed can gain an entry, a page can fail with a 503 or be slow, and a page's script writes its text after the page loads. Each test's name states what it verifies. The exported EPUB is validated with EPUBCheck. Downloads stay in Playwright's folder. `READKNIT_SCREENSHOTS=folder` saves screenshots of the screens to that folder.

## Known limits

- The extension's frames are hidden. A page that waits to be scrolled into view, or shown, before it fills in its content (lazy loading with `IntersectionObserver` or `requestAnimationFrame`) may be read without that content.
- Each page is requested twice: once to learn its type and once to run in the frame.
- A plugin renders a book in one call, which must finish within 60 s. Its assets are downloaded once, when the user approves them. A plugin does not receive a newer asset at the same URL until the plugin is added again.
