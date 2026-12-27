// Keep source revisions beside the ZIP. Only identify a commit when its own
// checkout is clean. A content digest still identifies local development builds.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const digest = (data) => createHash('sha256').update(data).digest('hex');
const sha256 = (file) => digest(readFileSync(file));
const revision = (value) => /^[0-9a-f]{40}$/.test(value) ? value : null;

function checkout(dir) {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  if (git('rev-parse', '--show-prefix') !== '') return null;
  if (git('status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude,glob)**/.DS_Store') !== '') return null;
  return revision(git('rev-parse', 'HEAD'));
}

function tree(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name)).sort();
  return digest(JSON.stringify(files.map((file) => [file, sha256(file)])));
}

const paths = { engine: 'extension/engine/generated', plugins: 'extension/plugins' };

function installed(name) {
  const path = 'vendor/' + name + '.json';
  const stored = existsSync(path) ? json(path) : { commit: null };
  const hash = tree(paths[name]);
  if (stored.sha256 && stored.sha256 !== hash) {
    throw new Error('Installed ' + name + ' changed. Reinstall it before packaging.');
  }
  return { ...stored, sha256: hash };
}

// A public checkout may include drafts. Restore the approved Git objects
// for release builds and refuse to package any unpinned scripts.
function releasedPlugins(restore = false) {
  const { plugins, releases } = json('extension/plugins/index.json');
  if (!plugins?.length || !releases) throw new Error('Missing approved plugin releases');
  for (const id of plugins) {
    const release = releases[id];
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !/^[a-f0-9]{40}$/.test(release?.blob)) {
      throw new Error('Missing approved release for ' + id);
    }
    const path = join(paths.plugins, id + '.js');
    const matches = data => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex') === release.blob;
    if (matches(readFileSync(path))) continue;
    if (!restore) throw new Error('Unreleased plugin changes in ' + id);
    const result = spawnSync('curl', ['--fail', '--silent', '--show-error', '--location',
      '-H', 'Accept: application/vnd.github.raw+json',
      'https://api.github.com/repos/ReadKnit/js-plugins/git/blobs/' + release.blob]);
    if (result.status !== 0 || !matches(result.stdout)) throw new Error('Cannot restore approved ' + id);
    writeFileSync(path, result.stdout);
  }
  for (const name of readdirSync(paths.plugins)) {
    if (name.endsWith('.js') && !plugins.includes(name.slice(0, -3))) throw new Error('Unlisted exporter ' + name);
  }
}

function build(zip, strict) {
  const index = json('extension/plugins/index.json');
  const info = {
    version: json('extension/manifest.json').version,
    extension: { commit: checkout('.'), sha256: tree('extension'), licenseSha256: sha256('LICENSE') },
    engine: installed('engine'),
    plugins: { ...installed('plugins'), versions: Object.fromEntries(index.plugins.map(id => [id, index.releases?.[id]?.version ?? null])) },
    zipSha256: sha256(zip),
  };
  if (strict) {
    releasedPlugins();
    for (const name of ['extension', 'engine', 'plugins']) {
      if (!revision(info[name].commit)) throw new Error('Missing clean ' + name + ' revision for release.');
    }
  }
  return info;
}

const [action, source, ref] = process.argv.slice(2);
if (action === 'engine' || action === 'plugins') {
  if (action === 'plugins' && source === '--commit') releasedPlugins(true);
  let record;
  if (source === '--public') {
    record = json(join(ref, 'release.json'));
  } else {
    record = { commit: source === '--commit' ? revision(ref) : checkout(ref) };
  }
  mkdirSync('vendor', { recursive: true });
  save('vendor/' + action + '.json', { ...record, sha256: tree(paths[action]) });
} else if (action === 'record' || action === 'verify') {
  if (!source?.endsWith('.zip') || process.argv.length > 5 || (ref && ref !== '--release')) {
    throw new Error('Expected a ZIP path and optional --release');
  }
  const file = source.replace(/\.zip$/, '.build.json');
  const info = build(source, ref === '--release');
  if (action === 'record') save(file, info);
  else if (!isDeepStrictEqual(json(file), info)) throw new Error('ZIP or build inputs changed. Rebuild and retest.');
  console.log(action === 'record' ? 'Recorded' : 'Verified', file, info.zipSha256);
} else {
  throw new Error('Expected engine, plugins, record or verify');
}
