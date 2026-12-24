import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('release records identify all inputs and reject stale, untracked or altered builds', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'package-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, data) => writeFileSync(join(cwd, file), data);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8' }).trim();
  const pack = (...args) => spawnSync('bash', ['scripts/package.sh', ...args], { cwd, encoding: 'utf8' });
  const zip = 'dist/readknit-1.2.3.zip';
  const read = (file) => readFileSync(join(cwd, file));
  for (const dir of ['scripts', 'extension/plugins', 'extension/engine/generated']) mkdirSync(join(cwd, dir), { recursive: true });
  for (const file of ['package.sh', 'build_info.mjs']) {
    copyFileSync(new URL('../scripts/' + file, import.meta.url), join(cwd, 'scripts', file));
  }
  write('scripts/reader_assets.mjs', '');
  write('.gitignore', 'vendor/\ndist/\nextension/plugins/\nextension/engine/generated/\n');
  write('LICENSE', 'license');
  write('extension/manifest.json', '{"version":"1.2.3"}');
  write('extension/plugins/index.json', '{"version":"2.0.1"}');
  for (const name of ['rknit_wasm.js', 'rknit_wasm_bg.wasm', 'THIRD-PARTY-LICENSES.md']) {
    write('extension/engine/generated/' + name, name);
  }
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  assert.equal(pack().status, 0);
  assert.match(pack('--release').stderr, /Missing clean engine revision/);
  for (const [component, sha] of [['engine', 'a'], ['plugins', 'b']]) {
    execFileSync(process.execPath, ['scripts/build_info.mjs', component, '--commit', sha.repeat(40)], { cwd });
  }
  const result = pack('--release');
  assert.equal(result.status, 0, result.stderr);
  const info = JSON.parse(read('dist/readknit-1.2.3.build.json'));
  assert.equal(info.extension.commit, git('rev-parse', 'HEAD'));
  assert.equal(info.engine.commit, 'a'.repeat(40));
  assert.equal(info.plugins.commit, 'b'.repeat(40));
  assert.equal(info.plugins.version, '2.0.1');
  const original = read(zip);
  assert.equal(info.zipSha256, createHash('sha256').update(original).digest('hex'));
  assert.equal(pack('--verify', '--release').status, 0);
  write('extension/untracked.js', 'unexpected');
  assert.match(pack('--verify', '--release').stderr, /Missing clean extension revision/);
  rmSync(join(cwd, 'extension/untracked.js'));
  write('extension/plugins/index.json', '{"version":"2.0.2"}');
  assert.match(pack('--release').stderr, /Installed plugins changed/);
  assert.deepEqual(read(zip), original);
  write('extension/plugins/index.json', '{"version":"2.0.1"}');
  write(zip, 'changed');
  assert.match(pack('--verify', '--release').stderr, /ZIP or build inputs changed/);
});
