# ReadKnit for Chrome: privacy

ReadKnit makes books from the web pages you choose. It collects no information about you. It sends nothing to its authors or to anyone else. The data of yours that it handles (the pages of your books, your cookies for their sites, and the URLs the pages came from) is handled on your computer, only to make the books you asked for.

- **What it downloads**: The pages of the books you ask it to make, and their images, from the sites that host them, when you ask. These downloads carry your cookies for those sites, as your browser's requests would, so a page behind your sign-in is downloaded as you see it. If you set a book's source to be watched, the page that lists the book's pages is requested again, in the same way, at the interval you chose, to notify you of new pages. Nothing is watched until you set an interval.
- **What a page being read downloads**: Each page is requested twice. The second time, it loads in a hidden frame where its own scripts run, as they do in a tab, so that a page whose content is filled in by a script is read in full. Whatever the page itself requests in that frame (its images, its scripts, anything it reports to its site or to others) is requested as it is when you visit the page, with your cookies. The frame cannot open a window, download a file, or use the camera, the microphone or your location.
- **What else it downloads, only when you ask, and without your cookies**:
  - A tokenizer you choose for Embedding Chunks, from where its model publishes it (`huggingface.co`, `cdn.jsdelivr.net` or `openaipublic.blob.core.windows.net`) or from the URL you provide.
  - The assets that a plugin you add depends on, each from the URL you approve when you add the plugin.

  These files are stored on your computer and passed to the export format as data.
- **What else it asks a book's site as it fetches**: The site's `robots.txt` and `/.well-known/tdmrep.json`. ReadKnit stores with the book whether the site reserves its pages from AI training or data mining. Export shows you this under the formats written for a model.
- **What it asks GitHub without being asked, without your cookies**: Whether ReadKnit's own plugins (the scripts that write its export formats) have a later version in their repository (`api.github.com`, `raw.githubusercontent.com`). ReadKnit requests the repository's list of the plugins and of what each version changes. It does this once a day, when the extension is installed or updated, and when you ask in Settings → Plugins. A later version is shown to you there with what it changes, and its scripts are downloaded only when you choose Update. No information about you or your books is sent with a request. GitHub sees the address the request comes from, as any site does. The scripts run in the same sandbox as the plugins you add.
- **What it keeps**:
  - In the browser's own storage for the extension (the origin private file system): your books, the tokenizers, ReadKnit's plugins as last downloaded, and the plugins' assets.
  - In the extension's storage: your settings, the plugins you added, and your display choices.

  This data stays on your computer. It is removed when you delete it or when you remove the extension. You can delete items one by one, or all at once in Settings → Content Updates → Advanced, which also resets the extension to its state when it was installed.

  If you share the library with ReadKnit on your computer (Settings → MCP, after you install it for the browser yourself), your books are stored in ReadKnit's library file on your computer instead. The extension reads and writes that file through that program. The file remains when the extension is removed. An assistant that you connect to that file (`rknit mcp`) reads the books in it, and can fetch and export as you can. What the assistant does with what it reads is covered by that assistant's own privacy policy, not this one.
- **What it reads**: The page on which you open New Book or Pick in Page, to find the pages of a book in it. It reads nothing else of your browsing. The extension injects a script into every page, but the script does nothing outside the extension's own frames. In those frames, the script reports when a page being read has settled and passes that page to the extension. To find the pages of a book, New Book also requests the feed that the page names and the site's sitemap from that page's site. It does this when it opens, in the same way that it downloads a book's pages.
- **What a plugin's file can ask for**: A plugin may name a page that lists the choices for one of its assets (for example, the languages of a dictionary). That page is downloaded, without your cookies, when the plugin's file is read, to show you the choices before you approve any.
- **What it changes of a site's answer**: For the frames in which it reads pages, and for no tab or window of yours, it removes the headers by which a site forbids being shown in a frame (`X-Frame-Options`, `Content-Security-Policy`), because reading a page in such a frame does not show it to anyone.
- **What it saves**: The files you export, in your downloads.
- **Speak** reads a book aloud using only the voices on your computer. A voice that would send the text elsewhere to be spoken is not offered.
- **Plugins** you add run in a sandbox with no network access. A plugin can access the book it exports and the assets you approved for it, and nothing else.

ReadKnit has no analytics, no accounts and no servers.

The data ReadKnit handles is used only for the extension's single purpose, which is making and keeping the books you ask for. None of it is sold, transferred, or used for anything else. This is what the Chrome Web Store's User Data Policy requires of an extension, including its Limited Use requirements.

[ReadKnit's legal page](https://github.com/ReadKnit/rknit/blob/main/LEGAL.md) describes who owns the pages and what you are responsible for when you fetch and export them. For questions about this page, open [an issue](https://github.com/ReadKnit/chrome-extension/issues) in the extension's repository.
