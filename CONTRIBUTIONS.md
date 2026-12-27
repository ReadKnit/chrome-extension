# Contributing to ReadKnit for Chrome

The extension uses Manifest V3 and plain JavaScript modules. The source in
`extension/` runs directly in Chrome once the WebAssembly engine, reader assets
and export plugins are installed.

## Build locally

Install Git, Node.js 22 or later, npm, Bash, curl and tar. The default build uses
a precompiled engine and needs no Rust toolchain.

```bash
git clone https://github.com/ReadKnit/chrome-extension
cd chrome-extension
bash scripts/fetch_engine.sh --public
```

The installer verifies the [published engine](https://github.com/ReadKnit/rknit/releases/latest)
against its SHA-256 digest and checks the API used by the extension worker before
replacing the engine. It also runs npm to install dependencies and prepare the
reader assets and plugins.

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**
and select `extension/`. Reload the extension after changing its source or engine.

To keep a development copy alongside your regular installation, run
`npm run side-by-side` and load `dist/side-by-side/`. The copy includes the
current branch name. Run the command again to refresh it.

## Work on the engine

For changes to [rknit](https://github.com/ReadKnit/rknit), build the engine from
a local checkout or a specific commit. Install Rust and LLVM with WebAssembly
support. Match `wasm-bindgen-cli` to the version in the engine’s `Cargo.lock`.
For example, an engine locked to 0.2.130 uses these tools.

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo install cargo-about --version 0.8.4 --locked
```

Choose one source per build.

| Command                                     | Source                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `bash scripts/fetch_engine.sh --local PATH` | A working tree, including uncommitted changes. Relative paths start in the current directory. |
| `bash scripts/fetch_engine.sh --commit SHA` | A full 40-character commit ID fetched into a temporary checkout.                              |
| `bash scripts/fetch_engine.sh --public`     | The latest published WASM archive.                                                            |

## Work on export plugins

The extension supplies `readknit/*` modules from `extension/plugin-library/`.
Edit shared helpers here and run `npm run plugins` to regenerate reader assets.
Plugin updates download exporter scripts only. Changes to helpers ship with the extension.
Local builds use working scripts so you can test drafts. The public installer
restores the approved Git blob for any exporter with pending edits. Release
packaging checks each script against its own entry in the plugin index.

The installer uses a sibling `js-plugins` checkout when present. Run
`npm run plugins` after editing it. To try a custom exporter, load the
[AsciiDoc example](examples/asciidoc.js) under **Settings → Plugins**.

See the [plugin contribution guide](https://github.com/ReadKnit/js-plugins#change-a-format)
for built-in formats. Unpacked builds can simulate plugin and content updates
under **Settings → Debugging**. Reload the Library tab to clear simulations.

## Run the tests

Install Rust and put `epubcheck` on your `PATH`. Clone
[ReadKnit/rknit](https://github.com/ReadKnit/rknit) into a directory named
`rknit` beside `chrome-extension`. The suite uses its saved pages and builds
the CLI for native messaging tests.

```bash
npx playwright install chromium
npm test
```

Each browser scenario starts in a fresh profile and seeds its own books. Once
the engine and plugins are installed, run the startup and storage checks with
`node --test --test-concurrency=1 tests/startup.test.mjs tests/storage.test.mjs`.

To run a single reader scenario by name, use
`node --test --test-name-pattern="chapter anchor" tests/extension.test.mjs`.

Playwright runs headless with disposable profiles. Keep native interaction
and audible playback tests on an isolated desktop.

### Browser and package selection

| Environment variable     | Value                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `READKNIT_CHROME`        | Path to a Chrome for Testing executable.                                                                                  |
| `READKNIT_EXTENSION_DIR` | Extracted extension directory containing `manifest.json`. Browser tests load this directory. Unit tests use the checkout. |
| `READKNIT_SCREENSHOTS`   | Directory for test screenshots.                                                                                           |

### Compatibility checks

- **Upgrade.** Set `READKNIT_PREVIOUS_DIR` to the extracted previous release and
  run `npm run test:upgrade`. The test upgrades an existing profile and checks
  offline reading, preferences, search and highlighting.
- **Native messaging.** On macOS or Linux, run `npm run test:released-cli` to
  check the installed CLI’s tools, sharing selection and disconnect behavior.
  Set `READKNIT_RELEASE_CLI` to test a specific executable.

## Release on GitHub

Start from a clean checkout with `zip` installed. Prepare the Chrome Web Store
ZIP using the latest public WASM release and the public plugins on main.

```bash
bash scripts/release.sh --prepare
```

Extract `dist/readknit-<version>.zip` to a fresh directory and run the tests
with `READKNIT_EXTENSION_DIR` set to that directory. Keep the adjacent
`.build.json` with your results. It records source revisions and checksums.
Run `npm run verify -- --release` and record the tested ZIP’s SHA-256.

After QA approval, sign in with `gh auth login` and supply the approved SHA-256.

```bash
bash scripts/release.sh --publish "$approved_sha256"
```

This rechecks the existing ZIP, public extension and plugin commits on main,
and engine tag. It uploads the ZIP and build record to a draft in
[GitHub Releases](https://github.com/ReadKnit/chrome-extension/releases),
checks both asset digests and publishes `v<version>` at the tested commit.
Inspect any interrupted draft on GitHub. Existing releases and tags are
never replaced. Submit the same ZIP separately to the Chrome Web Store.

For a development ZIP with the installed engine and plugins, run `npm run package`.
