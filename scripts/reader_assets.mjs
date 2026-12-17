import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const out = 'extension/reader-assets';
await mkdir(out, { recursive: true });
for (const [source, name] of [
  ['@highlightjs/cdn-assets/es/highlight.min.js', 'highlight.min.js'],
  ['@highlightjs/cdn-assets/LICENSE', 'highlight-LICENSE.txt'],
  ['temml/LICENSE', 'temml-LICENSE.txt'],
  ...['temml.mjs', 'Temml-Local.css', 'Temml.woff2'].map((name) => [`temml/dist/${name}`, name]),
]) {
  await writeFile(`${out}/${name}`, await readFile(`node_modules/${source}`));
}

// Package only the shared CommonJS helpers as static browser modules.
// Reader code never loads exporters or scripts installed through Settings.
for (const name of ['document', 'html', 'reader']) {
  const source = await readFile(`extension/plugins/library/${name}.js`, 'utf8');
  const imports = name === 'html' ? `import helpers from './document.js';
function require(id) {
  if (id === 'readknit/document') return helpers;
  throw new Error('Unknown reader dependency: ' + id);
}
` : '';
  await writeFile(`${out}/${name}.js`, `${imports}const module = {};
${source}
export default module.exports;
`);
}
