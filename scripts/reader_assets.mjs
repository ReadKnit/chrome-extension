import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const out = 'extension/reader-assets';
await mkdir(out, { recursive: true });
// Clear retired assets when rebuilding an existing unpacked installation.
for (const name of ['LindsayOldStyleNo2-1890-Regular.woff2', 'Lindsay-LICENSE.txt']) {
  await rm(`${out}/${name}`, { force: true });
}

// Preserve Fontsource's relative URLs and unicode ranges for offline loading.
await mkdir(`${out}/files`, { recursive: true });
for (const [name, id, axes] of [
  ['Inter', 'inter', 'standard'],
  ['Literata', 'literata', 'standard'],
  ['SourceCodePro', 'source-code-pro', 'wght'],
]) {
  const dir = `node_modules/@fontsource-variable/${id}`;
  await copyFile(`${dir}/LICENSE`, `${out}/${name}-LICENSE.txt`);
  for (const style of [axes, axes + '-italic']) {
    await copyFile(`${dir}/${style}.css`, `${out}/${name}-${style}.css`);
  }
  for (const file of await readdir(`${dir}/files`)) {
    if (file.includes(`-${axes}-`) && file.endsWith('.woff2')) {
      await copyFile(`${dir}/files/${file}`, `${out}/files/${file}`);
    }
  }
}
// Fontsource's notice omits the upstream Adobe copyright and reserved name.
// https://github.com/google/fonts/blob/main/ofl/sourcecodepro/OFL.txt
await copyFile('fonts/SourceCodePro-OFL.txt', `${out}/SourceCodePro-OFL.txt`);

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
