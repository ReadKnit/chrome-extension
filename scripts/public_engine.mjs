import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = process.argv[2];
const curl = ['--fail', '--silent', '--show-error', '--location', '--proto', '=https'];
const release = JSON.parse(execFileSync('curl', [...curl, 'https://api.github.com/repos/ReadKnit/rknit/releases/latest']));
const tag = release.tag_name;
if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  throw new Error('Expected a stable ReadKnit release.');
}
const name = `rknit-wasm-${tag.slice(1)}.tgz`;
const asset = release.assets.find((item) => item.name === name);
if (!asset) throw new Error(`ReadKnit ${tag} has no ${name} asset.`);

console.log(`Checking public ReadKnit engine ${tag}`);
const archive = join(directory, name);
execFileSync('curl', [...curl, '--output', archive, `https://github.com/ReadKnit/rknit/releases/download/${tag}/${name}`]);
const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (asset.digest !== `sha256:${digest}`) throw new Error(`Cannot verify the SHA-256 checksum of ${name}.`);
writeFileSync(join(directory, 'release.json'), JSON.stringify({
  tag, commit: /^[0-9a-f]{40}$/.test(release.target_commitish) ? release.target_commitish : null, archiveSha256: digest,
}));

for (const file of ['rknit_wasm.js', 'rknit_wasm_bg.wasm', 'THIRD-PARTY-LICENSES.md']) {
  const data = execFileSync('tar', ['-xOzf', archive, `package/${file}`], { maxBuffer: 64 * 1024 * 1024 });
  if (!data.length) throw new Error(`Empty ${file} in ${name}.`);
  writeFileSync(join(directory, file), data);
}
