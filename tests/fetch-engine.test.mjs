import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'engine-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const source = join(cwd, 'local engine');
  const script = join(cwd, 'extension/scripts/fetch_engine.sh');
  mkdirSync(join(cwd, 'extension/scripts'), { recursive: true });
  copyFileSync(new URL('../scripts/fetch_engine.sh', import.meta.url), script);
  copyFileSync(new URL('../scripts/public_engine.mjs', import.meta.url), join(cwd, 'extension/scripts/public_engine.mjs'));
  copyFileSync(new URL('../scripts/build_info.mjs', import.meta.url), join(cwd, 'extension/scripts/build_info.mjs'));
  const env = {
    ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(source).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/ReadKnit/rknit.git',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  const run = (...args) => spawnSync('bash', [script, ...args], { cwd, env, encoding: 'utf8' });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    ...args], { cwd: source, env, encoding: 'utf8' }).trim();
  return { run, source, git, cwd, env };
}

test('engine install requires exactly one explicit source and a full commit ID', (t) => {
  const { run } = fixture(t);
  for (const args of [[], ['--local'], ['--commit', 'main'], ['--commit', 'abc123'],
    ['--local', '.', '--commit', '0'.repeat(40)], ['--latest'], ['--public', 'extra'], ['--public', '--commit', '0'.repeat(40)]]) {
    const result = run(...args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--commit/);
  }
});

test('local builds see working changes and commit builds use the requested snapshot', (t) => {
  const { run, source, git } = fixture(t);
  mkdirSync(join(source, 'scripts'), { recursive: true });
  // Stop at the build boundary without needing a Rust toolchain or npm.
  const build = (label) => writeFileSync(join(source, 'scripts/build_wasm.sh'),
    `echo "${label} $1"\nexit 42\n`);
  git('init', '-q');
  build('selected');
  git('add', '.');
  git('commit', '-qm', 'first');
  const sha = git('rev-parse', 'HEAD');
  build('newer');
  git('commit', '-qam', 'second');
  build('working');

  const local = run('--local', 'local engine');
  assert.equal(local.status, 42, local.stderr);
  assert.match(local.stdout, /working browser/);
  const remote = run('--commit', sha);
  assert.equal(remote.status, 42, remote.stderr);
  assert.match(remote.stdout, /selected browser/);
});

test('public installs only the verified, compatible WASM asset of the latest release', (t) => {
  const { run, cwd, env } = fixture(t);
  const output = join(cwd, 'extension/extension/engine/generated');
  mkdirSync(output, { recursive: true });
  const installed = join(output, 'rknit_wasm_bg.wasm');
  writeFileSync(installed, 'previous');
  const pkg = join(cwd, 'package');
  mkdirSync(pkg);
  writeFileSync(join(pkg, 'rknit_wasm_bg.wasm'), 'new');
  writeFileSync(join(pkg, 'THIRD-PARTY-LICENSES.md'), 'notices');
  const archive = join(cwd, 'release.tgz');
  function release(methods, corrupt = false, discovery = true) {
    writeFileSync(join(pkg, 'rknit_wasm.js'), `
      export function initSync() {}
      export default function init() {}
      ${discovery ? "export function discoverPages() {}" : ""}
      export { initSync as readPages, initSync as readPagesAgain, initSync as readMissingOf, initSync as linksInHtml,
        initSync as exportPluginOf, initSync as exportPluginsOf, initSync as pagesAgain, initSync as pagesUnasked, initSync as checkPluginMetadata, initSync as errorCodeForHttpStatus };
      export class Library {
        static open() {} documents() {} outline() {} search() {} updateDetails() {} deleteDocument() {}
        document() {} store() {} storeMissingRead() {} exportPlugin() {} ${methods}
      }`);
    execFileSync('tar', ['-czf', archive, 'package'], { cwd });
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(join(cwd, 'release.json'), JSON.stringify({
      tag_name: 'v1.2.3', target_commitish: 'a'.repeat(40),
      assets: [{ name: 'rknit-wasm-1.2.3.tgz', digest: 'sha256:' + (corrupt ? 'bad' : digest) }],
    }));
  }

  env.PATH = cwd + ':' + env.PATH;
  env.FIXTURE = cwd;
  writeFileSync(join(cwd, 'npm'), '#!/bin/sh\ntouch "$FIXTURE/npm-ran"\n', { mode: 0o755 });
  writeFileSync(join(cwd, 'curl'), `#!/bin/bash
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) out=$2; shift ;;
    https://api.github.com/repos/ReadKnit/rknit/releases/latest) cat "$FIXTURE/release.json"; exit ;;
    https://github.com/ReadKnit/rknit/releases/download/v1.2.3/rknit-wasm-1.2.3.tgz) cp "$FIXTURE/release.tgz" "$out"; exit ;;
  esac
  shift
done
exit 1
`, { mode: 0o755 });

  release('', true);
  assert.match(run('--public').stderr, /checksum/);
  release('section() {} exportPlugins() {}');
  const rejected = run('--public');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Incompatible engine: Library.asset/);
  assert.equal(readFileSync(installed, 'utf8'), 'previous');
  assert.equal(existsSync(join(cwd, 'npm-ran')), false);

  release('section() {} asset() {}', false, false);
  assert.match(run('--public').stderr, /Incompatible engine: discoverPages/);
  assert.equal(readFileSync(installed, 'utf8'), 'previous');

  release('section() {} asset() {}');
  assert.match(run('--public').stderr, /Incompatible engine: Library.exportPlugins/);
  assert.equal(readFileSync(installed, 'utf8'), 'previous');
  release('section() {} asset() {} exportPlugins() {}');
  const accepted = run('--public');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(readFileSync(installed, 'utf8'), 'new');
  assert.equal(readFileSync(join(output, 'THIRD-PARTY-LICENSES.md'), 'utf8'), 'notices');
  assert.ok(existsSync(join(cwd, 'npm-ran')));
  const info = JSON.parse(readFileSync(join(cwd, 'extension/vendor/engine.json')));
  assert.equal(info.tag, 'v1.2.3');
  assert.equal(info.commit, 'a'.repeat(40));
  assert.equal(info.archiveSha256, createHash('sha256').update(readFileSync(archive)).digest('hex'));
});
