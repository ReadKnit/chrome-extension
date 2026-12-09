# Notices

ReadKnit for Chrome is Copyright (c) 2019 Ahmed Ali and is released under the [MIT license](LICENSE).

## What the extension holds

- **The engine**, `rknit-wasm`: ReadKnit's engine ([rknit](https://github.com/ReadKnit/rknit), MIT) built as WebAssembly. It includes the engine's Rust dependencies, each under its own license.
  - [The engine's third-party licenses](https://github.com/ReadKnit/rknit/blob/main/THIRD-PARTY-LICENSES.md) lists the crates under the text of each license. The package built for the Chrome Web Store includes that file.
  - [The engine's notices](https://github.com/ReadKnit/rknit/blob/main/NOTICE.md) state which crates are under which license.
- **The plugins**, in `extension/plugins`: ReadKnit's own plugins ([js-plugins](https://github.com/ReadKnit/js-plugins), MIT). They contain no third-party code.
- The extension contains no other third-party code. Its pages use no framework and no library.

Playwright (Apache-2.0) runs the tests. It is not part of the extension.

## What it downloads

- The pages and images of the books a user requests belong to their sites and their authors. ReadKnit grants no rights to them. [LEGAL.md](https://github.com/ReadKnit/rknit/blob/main/LEGAL.md) describes the user's responsibilities when fetching and exporting them.
- A tokenizer's vocabulary is downloaded when a user chooses a tokenizer for the embedding chunks. It is downloaded from where it is published, or from the URL the user provides. It belongs to its publisher and is subject to the terms it is published under. None of these vocabularies is included in the extension as installed:
  - OpenAI's `cl100k_base` and `o200k_base` encodings, from copies on Hugging Face and in the npm package `gpt-tokenizer`, or otherwise from OpenAI's own storage.
  - Voyage AI's `voyage-3`, BAAI's `bge-small-en-v1.5` and `bge-m3`, Nomic's `nomic-embed-text-v1.5` and Qwen's `Qwen3-Embedding`, each from its publisher's repository on Hugging Face.
- A plugin that a user adds belongs to its author.

## Names

Chrome and Google Docs are trademarks of Google LLC. The other product names that ReadKnit mentions belong to their respective owners. ReadKnit is not made, endorsed or supported by any of them. See [the names](https://github.com/ReadKnit/rknit/blob/main/LEGAL.md#names).
