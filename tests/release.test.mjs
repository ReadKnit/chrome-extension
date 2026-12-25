import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('release publishes only the approved archive and verified GitHub draft', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = name => join(cwd, name);
  const hash = data => createHash('sha256').update(data).digest('hex');
  const write = (name, data) => writeFileSync(file(name), data, { mode: 0o755 });
  for (const dir of ['scripts', 'extension', 'dist']) mkdirSync(file(dir));
  copyFileSync(new URL('../scripts/release.sh', import.meta.url), file('scripts/release.sh'));
  write('extension/manifest.json', '{"version":"1.2.3"}');
  const commit = 'a'.repeat(40);
  const digest = hash('tested');
  const record = JSON.stringify({
    extension: { commit }, engine: { commit, tag: 'v2.0.0' }, plugins: { commit }, zipSha256: digest,
  });
  write('dist/readknit-1.2.3.zip', 'tested');
  write('dist/readknit-1.2.3.build.json', record);
  for (const name of ['fetch_engine', 'fetch_plugins', 'package']) {
    write('scripts/' + name + '.sh', `echo "${name} $*" >> calls\n`);
  }
  write('git', `#!/bin/bash
case "$*" in
  rev-parse*|status*) exit 0 ;;
  *--exit-code*) echo "$REMOTE" ;;
  ls-remote*) echo "$TAG" ;;
  *) exit 1 ;;
esac
`);
  write('gh', `#!/bin/bash
echo "$*" >> calls
case "$*" in
  "api repos/ReadKnit/chrome-extension/releases --paginate"*) echo "$EXISTING" ;;
  "release create "*) exit 0 ;;
  "release view "*) echo 42 ;;
  "api repos/ReadKnit/chrome-extension/releases/42") echo "$DRAFT" ;;
  "api --method PATCH "*) exit 0 ;;
  *) exit 1 ;;
esac
`);
  const draft = JSON.stringify({ draft: true, tag_name: 'v1.2.3', target_commitish: commit,
    assets: [{ name: 'readknit-1.2.3.zip', digest: 'sha256:' + digest },
      { name: 'readknit-1.2.3.build.json', digest: 'sha256:' + hash(record) }] });
  function run(args, extra = {}) {
    write('calls', '');
    const env = { ...process.env, PATH: cwd + ':' + process.env.PATH, REMOTE: commit, DRAFT: draft,
      TAG: '', EXISTING: '', ...extra };
    const result = spawnSync('bash', ['scripts/release.sh', ...args], { cwd, env, encoding: 'utf8' });
    return { ...result, calls: readFileSync(file('calls'), 'utf8') };
  }
  assert.equal(run(['--prepare']).calls,
    'fetch_engine --public\nfetch_plugins --latest\npackage --release\npackage --verify --release\n');
  const publish = ['--publish', digest];
  for (const result of [run([]), run(['--publish']), run(['--publish', hash('other')]),
    run(publish, { REMOTE: 'b'.repeat(40) }), run(publish, { TAG: 'taken' }),
    run(publish, { EXISTING: 'v1.2.3' })]) {
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /release create|PATCH/);
  }
  const broken = run(publish, { DRAFT: draft.replace(digest, hash('wrong')) });
  assert.match(broken.stderr, /Draft verification failed/);
  assert.doesNotMatch(broken.calls, /PATCH/);
  const ok = run(publish);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.calls, /^package --verify --release\n/);
  assert.ok(ok.calls.includes('release create v1.2.3 dist/readknit-1.2.3.zip dist/readknit-1.2.3.build.json ' +
    '--repo ReadKnit/chrome-extension --target ' + commit + ' --draft'));
  assert.match(ok.calls, /PATCH repos\/ReadKnit\/chrome-extension\/releases\/42 -F draft=false/);
});
