import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { GATE_CONFIG } from '../plugins/aidrian/lib/git.mjs';
import { PASS, settings } from '../scripts/quick-repository.mjs';
import { SKIP_OFF, SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const OFF = { skip: process.env.AIDRIAN_TEST_GIT === 'real' ? `${SKIP_OFF}AIDRIAN_TEST_GIT=real`
  : process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` };
// A variable the quick calls do not know, so git itself runs.
const REAL = { GIT_OPTIONAL_LOCKS: '1' };

function start(args, cwd, more = {}, options = {}) {
  // process-proof: the pid of the answer says whether a real git ran, which is what these tests are about
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...more }, ...options });
  return { quick: result.pid === process.pid, status: result.status, out: result.stdout, err: result.stderr };
}
// What git itself says.
const truth = (cwd, ...args) => {
  const { status, out, err } = start(args, cwd, REAL);
  assert.equal(status, 0, `git ${args.join(' ')}: ${err}`);
  return out;
};

function folder(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-quick-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

const write = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
};

// What a repository is, as git reads it and as its files hold it.
const facts = (dir) => ({
  status: truth(dir, 'status', '--porcelain', '--branch', '--ignored'),
  staged: truth(dir, 'ls-files', '--stage'),
  refs: truth(dir, 'for-each-ref', '--format=%(refname) %(objectname)'),
  log: truth(dir, 'log', '--all', '--format=raw'),
  fsck: truth(dir, 'fsck', '--strict', '--no-dangling'),
  ...Object.fromEntries(['HEAD', 'config', 'COMMIT_EDITMSG', 'logs/HEAD', 'logs/refs/heads/main', 'logs/refs/remotes/origin/main', 'info/exclude']
    .map((name) => [name, existsSync(path.join(dir, '.git', name)) ? readFileSync(path.join(dir, '.git', name), 'utf8') : null])),
});

test('each call answered in process leaves what git itself leaves: the same ids, index, refs, logs, and config', OFF, (t) => {
  const base = folder(t);
  const twins = [path.join(base, 'quick'), path.join(base, 'real')];
  for (const dir of twins) mkdirSync(dir);
  const both = (...args) => {
    const quick = start(args, twins[0]);
    assert.deepEqual([quick.quick, quick.status, quick.err], [true, 0, ''], args.join(' '));
    // git takes the second the quick call wrote, so the ids can be the same.
    const held = args.includes('commit') || args[0] === 'update-ref' ? readFileSync(path.join(twins[0], '.git/logs', args[0] === 'update-ref' ? args[1] : 'HEAD'), 'utf8').trimEnd().split('\n').at(-1) : null;
    const [, at] = /> (\d+ [+-]\d{4})(?:\t|$)/u.exec(held ?? '') ?? [];
    const real = start(args, twins[1], { ...REAL, ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}) });
    assert.deepEqual([real.quick, real.status, real.out], [false, 0, quick.out], `${args.join(' ')}: ${real.err}`);
  };
  const change = (step) => twins.forEach(step);
  const same = (what) => assert.deepEqual(facts(twins[0]), facts(twins[1]), what);

  both('init', '-q', '-b', 'main');
  both('config', 'user.email', 't@example.com');
  both('config', 'user.name', 'Test');
  both('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  same('a new repository');
  change((dir) => {
    // Names that sort differently as files and as folders, a link, a program, and an empty file.
    write(dir, { 'a.txt': 'a\n', 'a/b/c.txt': 'c\n', 'a-b': 'dash\n', 'a0': 'zero', 'lib/x y.mjs': 'x\n', 'lib/empty': '' });
    symlinkSync('a.txt', path.join(dir, 'link'));
    writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\n');
    chmodSync(path.join(dir, 'run.sh'), 0o755);
  });
  both('add', '.');
  same('files added');
  both('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'first');
  same('the first commit');
  both('update-ref', 'refs/remotes/origin/main', 'HEAD');
  for (const name of ['HEAD', 'main', 'refs/heads/main', 'refs/remotes/origin/main', 'origin/main', 'HEAD^{tree}']) both('rev-parse', name);
  change((dir) => {
    // A file becomes a folder, a folder a file, and one goes.
    rmSync(path.join(dir, 'a-b'));
    write(dir, { 'a-b/in.txt': 'in\n', 'a.txt': 'b\n' });
    rmSync(path.join(dir, 'a'), { recursive: true });
    writeFileSync(path.join(dir, 'a'), 'file\n');
    rmSync(path.join(dir, 'a0'));
  });
  both('add', 'a.txt');
  same('one file added, the rest changed');
  both('commit', '-qm', 'only a.txt', '-m', 'A body\nof two lines');
  both('add', '-A');
  both('commit', '-q', '-m', 'the rest\nin two lines');
  both('commit', '-q', '--allow-empty', '-m', 'nothing');
  both('update-ref', 'refs/remotes/origin/main', 'HEAD');
  same('more commits');
  change((dir) => write(dir, { 'lib/deep/one.txt': '1\n', 'lib/deep/two.txt': '2\n', 'other.txt': 'o\n' }));
  both('add', 'lib/deep', 'other.txt');
  same('a folder and a file added by name');
  // Ignored names, at the top and further down, and a folder of them.
  change((dir) => write(dir, { '.gitignore': '# a note\n.local.json\n*.input\nout/\n', '.local.json': '{}', 'lib/x.input': 'x', 'out/a': 'a', 'lib/out/b': 'b', 'lib/kept': 'k', 'lib/deep/out': 'a file' }));
  both('add', '.');
  both('commit', '-q', '-m', 'with an ignore file');
  same('an ignore file');
  // git goes on in the repository the quick calls made.
  for (const dir of twins) truth(dir, 'mv', 'other.txt', 'moved.txt');
  both('commit', '-q', '-m', 'moved');
  same('after a change git staged');
});

test('a file changed in the same moment it was added is still seen as changed', OFF, (t) => {
  const dir = folder(t);
  assert.equal(start(['init', '-q'], dir).quick, true);
  write(dir, { one: 'aaa\n', two: 'x\n' });
  assert.equal(start(['add', 'one'], dir).quick, true);
  // The same size and the same times, set after the index was written, so only the content tells.
  const soon = new Date(Date.now() + 5000);
  utimesSync(path.join(dir, 'one'), soon, soon);
  assert.equal(start(['add', 'one'], dir).quick, true);
  writeFileSync(path.join(dir, 'one'), 'bbb\n');
  utimesSync(path.join(dir, 'one'), soon, soon);
  assert.equal(start(['add', 'two'], dir).quick, true);
  assert.equal(truth(dir, 'status', '--porcelain'), 'AM one\nA  two\n');
});

test('git itself answers whatever is not a plain call in a plain repository', OFF, (t) => {
  const base = folder(t);
  let made = 0;
  const plain = () => {
    const dir = path.join(base, `r${made += 1}`);
    assert.equal(start(['init', '-q', '-b', 'main', dir], base).quick, true);
    write(dir, { file: 'text\n' });
    assert.equal(start(['add', '.'], dir).quick, true);
    return dir;
  };
  const hook = (dir) => (write(dir, { '.git/hooks/pre-commit': '#!/bin/sh\nexit 1\n' }), chmodSync(path.join(dir, '.git/hooks/pre-commit'), 0o755));
  const COMMIT = ['commit', '-q', '-m', 'x'];
  const fake = path.join(base, 'bin');
  write(fake, { git: '#!/bin/sh\necho fake\n' });
  chmodSync(path.join(fake, 'git'), 0o755);
  // [what, args, before, env, options, exit status]
  const cases = [
    ['a hook', COMMIT, hook, {}, {}, 1],
    ['nothing to commit', COMMIT, (dir) => start(COMMIT, dir), {}, {}, 1],
    ['an ignore file with a rule this does not know', ['add', '.'], (dir) => write(dir, { '.gitignore': '!file\n' })],
    ['a name in another case than its rule', ['add', '.'], (dir) => write(dir, { '.gitignore': 'Notes\n', notes: 'x' })],
    ['an ignored file that is tracked', ['add', '.'], (dir) => write(dir, { '.gitignore': 'file\n' })],
    ['an ignored file added by name', ['add', 'x.input'], (dir) => write(dir, { '.gitignore': '*.input\n', 'x.input': 'x' }), {}, {}, 1],
    ['an ignore file further down', ['add', 'a/b'], (dir) => write(dir, { 'a/b': 'x', 'c/.gitignore': 'x' })],
    ['an attributes file', ['add', '-A'], (dir) => write(dir, { '.gitattributes': '* text\n' })],
    ['an attributes file a rule ignores', ['add', '-A'], (dir) => write(dir, { '.gitignore': '.gitattributes\n', '.gitattributes': '*.txt text eol=lf\n', 'a.txt': 'a\r\n' })],
    ['the same, for a file added by name', ['add', 'a.txt'], (dir) => write(dir, { '.gitignore': '.gitattributes\n', '.gitattributes': '*.txt text eol=lf\n', 'a.txt': 'a\r\n' })],
    ['a file of the git folder', ['add', '.git/config'], null, {}, {}, null],
    ['an index no one can read', ['add', '.'], (dir) => chmodSync(path.join(dir, '.git/index'), 0), {}, {}, 128],
    ['a commit that cannot be unpacked', ['rev-parse', 'HEAD^{tree}'], (dir) => {
      start(COMMIT, dir);
      const id = start(['rev-parse', 'HEAD'], dir).out.trim();
      const file = path.join(dir, '.git/objects', id.slice(0, 2), id.slice(2));
      chmodSync(file, 0o644);
      writeFileSync(file, 'no object');
    }, {}, {}, 128],
    ['an exclude rule', ['add', '-A'], (dir) => write(dir, { '.git/info/exclude': 'file\n' })],
    ['a repository inside', ['add', '-A'], (dir) => (start(['init', '-q', 'in'], dir), truth(dir, '-C', 'in', 'commit', '-q', '--allow-empty', '-m', 'in'))],
    ['a submodule', ['add', '-A'], (dir) => (start(COMMIT, dir), mkdirSync(path.join(dir, 'sub')), truth(dir, 'update-index', '--add', '--cacheinfo', `160000,${start(['rev-parse', 'HEAD'], dir).out.trim()},sub`))],
    ['a missing file', ['add', 'gone'], null, {}, {}, 128],
    ['a pattern', ['add', '*'], null],
    ['a name past ASCII', ['add', '-A'], (dir) => write(dir, { 'café': 'x' })],
    ['a setting this does not know', ['add', '-A'], (dir) => truth(dir, 'config', 'core.autocrlf', 'input')],
    ['a merge under way', COMMIT, (dir) => (start(COMMIT, dir), write(dir, { '.git/MERGE_HEAD': `${start(['rev-parse', 'HEAD'], dir).out}`, file: 'more\n' }), truth(dir, 'add', 'file'))],
    ['a ref that is not there', ['rev-parse', 'HEAD'], null, {}, {}, 128],
    ['two refs of one name', ['rev-parse', 'main'], (dir) => (start(COMMIT, dir), truth(dir, 'tag', 'main'))],
    ['a folder inside the repository', ['rev-parse', 'HEAD'], (dir) => (start(COMMIT, dir), mkdirSync(path.join(dir, 'in'))), {}, { sub: 'in' }],
    ['a message git cleans up', ['commit', '-q', '-m', 'x  \n'], null],
    ['a commit that prints', ['commit', '-m', 'x'], null],
    ['a repository that is there', ['init', '-q'], null],
    ['a setting there already', ['config', 'user.name', 'b'], (dir) => start(['config', 'user.name', 'a'], dir)],
    ['a date', COMMIT, null, { GIT_AUTHOR_DATE: '1700000000 +0000' }],
    ['another index', ['add', '.'], null, { GIT_INDEX_FILE: path.join(base, 'index') }],
    ['a fake git', ['rev-parse', 'HEAD'], (dir) => start(COMMIT, dir), { PATH: `${fake}${path.delimiter}${process.env.PATH}` }],
    ['input', ['rev-parse', 'HEAD'], (dir) => start(COMMIT, dir), {}, { input: '' }],
    ['a write of the plugin', [...GATE_CONFIG, 'update-ref', 'refs/remotes/origin/main', 'HEAD'], (dir) => start(COMMIT, dir)],
    ['a read with one of the plugin`s settings missing', [...GATE_CONFIG.slice(2), 'rev-parse', '--show-toplevel'], null],
  ];
  for (const [what, args, before, env = {}, { sub = '.', ...options } = {}, status = 0] of cases) {
    const dir = plain();
    before?.(dir);
    const answer = start(args, path.join(dir, sub), env, options);
    // git takes a path in its own folder with no error on some versions, and stages nothing.
    assert.deepEqual([answer.quick, answer.status], [false, status ?? answer.status], `${what}: ${answer.err}`);
  }
});

test('a fake git that a relative or an empty PATH entry finds from the call`s folder runs', OFF, (t) => {
  const base = folder(t);
  for (const [entry, at] of [['bin', 'bin/git'], ['', 'git']]) {
    const dir = path.join(base, entry || 'here');
    // Under another name and linked, so it stays the plain file written here (scripts/quick-scripts.mjs).
    write(dir, { 'fake.sh': '#!/bin/sh\necho fake\n', 'bin/kept': '' });
    chmodSync(path.join(dir, 'fake.sh'), 0o755);
    symlinkSync(path.join(dir, 'fake.sh'), path.join(dir, at));
    assert.deepEqual(start(['init', '-q', 'new'], dir, { PATH: `${entry}${path.delimiter}${process.env.PATH}` }), { quick: false, status: 0, out: 'fake\n', err: '' }, `PATH entry "${entry}"`);
  }
});

test('a fake git put into a folder already on PATH runs', OFF, (t) => {
  const dir = folder(t);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const kept = process.env.PATH;
  t.after(() => { process.env.PATH = kept; });
  process.env.PATH = `${bin}${path.delimiter}${kept}`;
  assert.equal(start(['init', '-q', 'one'], dir).quick, true);
  write(dir, { 'fake.sh': '#!/bin/sh\necho fake\n' });
  chmodSync(path.join(dir, 'fake.sh'), 0o755);
  symlinkSync(path.join(dir, 'fake.sh'), path.join(bin, 'git'));
  assert.deepEqual(start(['init', '-q', 'two'], dir), { quick: false, status: 0, out: 'fake\n', err: '' });
});

test('a setting with more space than git writes goes to git, which drops it', () => {
  const url = 'https://example.com/o/r.git';
  const text = (value) => `[remote "origin"]\n\turl =${value}\n`;
  assert.equal(settings(text(` ${url}`)).get('remote.origin.url'), url);
  for (const value of [`   ${url}`, ` \t${url}`, ` ${url} `]) assert.throws(() => settings(text(value)), (error) => error === PASS, JSON.stringify(value));
});

test('each read of the plugin answered in process gives what git itself gives', OFF, (t) => {
  const base = folder(t);
  const dir = path.join(base, 'one');
  const commit = (files, message) => {
    write(dir, files);
    start(['add', '.'], dir);
    assert.equal(start(['commit', '-q', '-m', message], dir).quick, true);
    return start(['rev-parse', 'HEAD'], dir).out.trim();
  };
  // Both answers to one read, the same. With `quick` false the read must reach git, whose answer needs no second one.
  const same = (args, quick = true, where = dir) => {
    const mine = start([...GATE_CONFIG, ...args], where);
    assert.equal(mine.quick, quick, args.join(' '));
    // A git that never started leaves no exit status.
    if (!quick) return assert.equal(typeof mine.status, 'number', args.join(' '));
    const real = start([...GATE_CONFIG, ...args], where, REAL);
    assert.deepEqual([mine.status, mine.out, mine.err], [real.status, real.out, real.err], args.join(' '));
    assert.equal(real.quick, false);
  };
  const PLACE = [
    ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel'], ['rev-parse', '--show-prefix'], ['rev-parse', '--show-toplevel'],
    ['worktree', 'list', '--porcelain'], ['remote'], ['symbolic-ref', '--quiet', 'HEAD'], ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'],
    ['config', '--get', 'remote.origin.url'], ['config', '--local', '--no-includes', '--get-all', 'remote.origin.url'], ['config', 'user.name'],
    ['config', '--get-regexp', '^remote\\..*\\.url$'], ['config', '--get-regexp', '^credential\\..*helper$'],
    ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main^{commit}'], ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD^{commit}'],
  ];
  start(['init', '-q', '-b', 'main', dir], base);
  for (const args of PLACE) same(args);
  const first = commit({ 'a.txt': 'é\n', 'a/b/c.txt': 'c\n', 'a-b': 'x', 'lib/x y': '' }, 'first');
  start(['remote', 'add', 'upstream', 'https://github.com/acme/other.git'], dir);
  start(['remote', 'add', 'origin', 'https://github.com/acme/notes.git'], dir);
  start(['update-ref', 'refs/remotes/origin/main', 'HEAD'], dir);
  const second = commit({ 'a.txt': 'two\n' }, 'second\n\nparent of nothing');
  truth(dir, 'switch', '-q', '-c', 'side', first);
  const side = commit({ side: 's' }, 'side');
  for (const args of PLACE) same(args);
  for (const name of [first, `${first}^{commit}`, `${first}^{tree}`, 'HEAD', 'HEAD^{tree}', 'refs/heads/main', 'refs/heads/gone', 'refs/heads/gone^{commit}']) same(['rev-parse', '--verify', '--quiet', name]);
  for (const file of ['a.txt', 'a/b/c.txt', 'lib/x y']) for (const args of [['show', `${first}:${file}`, '--'], ['show', `HEAD:./${file}`, '--'], ['cat-file', '-p', `${first}:${file}`]]) same(args);
  for (const flag of ['-e', '-t']) for (const file of ['a.txt', 'a/b']) same(['cat-file', flag, `refs/heads/main:${file}`]);
  for (const file of ['a.txt', 'a', 'a/b', 'a/b/c.txt', 'a.txt/no', 'gone']) for (const more of [[], ['--full-tree']]) same(['ls-tree', '-z', ...more, '--name-only', first, '--', file]);
  same(['ls-tree', '-r', '--name-only', '-z', second]);
  const marked = commit({ 'n.md': 'a mark:here\n', 'a/deep.md': '\0mark:here', 'other.md': 'mark', 'n.txt': 'mark:here' }, 'marked');
  for (const at of [marked, 'HEAD', first]) for (const pattern of ['*.md', '*.txt']) same(['grep', '-l', '-z', '-F', 'mark:here', at, '--', pattern]);
  for (const flags of [[], ['--all'], ['--push', '--all']]) same(['remote', 'get-url', ...flags, 'origin']);
  truth(dir, 'config', 'remote.origin.pushurl', 'https://github.com/acme/push.git');
  for (const flags of [[], ['--push', '--all']]) same(['remote', 'get-url', ...flags, 'origin']);

  // Git's own to answer, whatever it says.
  mkdirSync(path.join(dir, 'in'));
  same(['rev-parse', '--show-prefix'], false, path.join(dir, 'in'));
  // The `..` after a link is the folder above what the link leads to, here another repository.
  start(['init', '-q', path.join(base, 'far')], base);
  mkdirSync(path.join(base, 'far/deep'));
  symlinkSync(path.join(base, 'far/deep'), path.join(dir, 'link'));
  same(['rev-parse', '--show-toplevel'], false, `${dir}/link/..`);
  rmSync(path.join(dir, 'link'));
  for (const args of [['show', `${first}:gone`, '--'], ['show', `${first}:a`, '--'], ['show', `${first}:../a.txt`, '--'], ['cat-file', '-e', `${first}:gone`], ['remote', 'get-url', 'gone'],
    ['rev-parse', '--verify', '--quiet', `${'1'.repeat(40)}^{commit}`], ['rev-parse', '--verify', '--quiet', 'main'], ['ls-tree', '-z', '--name-only', first, '--', 'a/'], ['config', '--get', 'core.hooksPath'],
    ['rev-parse', '--verify', '--quiet', 'refs/heads/a\nb'], ['merge-base', second, side], ['merge-base', '--is-ancestor', first, side]]) same(args, false);
  // Objects that unpack and are not what they say, each under its own right id.
  const made = [];
  const put = (type, body, length = body.length) => {
    const bytes = Buffer.concat([Buffer.from(`${type} ${length}\0`), Buffer.from(body, 'latin1')]);
    const id = createHash('sha1').update(bytes).digest('hex');
    const file = `.git/objects/${id.slice(0, 2)}/${id.slice(2)}`;
    write(dir, { [file]: deflateSync(bytes) });
    made.push(path.join(dir, file));
    return id;
  };
  const by = 'author t <t@example.com> 1700000000 +0000\ncommitter t <t@example.com> 1700000000 +0000\n\nx\n';
  const holding = (tree) => put('commit', `tree ${tree}\n${by}`);
  const record = `100644 a\0${'\x01'.repeat(20)}`;
  const broken = {
    'no end of a name': holding(put('tree', `100644 ${'a'.repeat(30)}`)), 'a cut id': holding(put('tree', record.slice(0, -1))), 'an empty name': holding(put('tree', record.replace('a', ''))),
    'a mode of letters': holding(put('tree', record.replace('100644', 'mode'))), 'a wrong length': holding(put('tree', record, record.length + 1)), 'no tree line': put('commit', by),
  };
  for (const [what, id] of Object.entries(broken)) assert.equal(start([...GATE_CONFIG, 'ls-tree', '-r', '--name-only', '-z', id], dir).quick, false, what);
  assert.equal(start([...GATE_CONFIG, 'ls-tree', '-r', '--name-only', '-z', holding(put('tree', record))], dir).quick, true, 'the same record, whole');
  // A commit whose tree is not there, and a HEAD and a ref that are links.
  same(['rev-parse', '--verify', '--quiet', `${holding('1'.repeat(40))}^{tree}`], false);
  for (const file of made) rmSync(file, { force: true });
  symlinkSync('main', path.join(dir, '.git/refs/heads/linked'));
  same(['rev-parse', '--verify', '--quiet', 'refs/heads/linked^{commit}'], false);
  rmSync(path.join(dir, '.git/refs/heads/linked'));
  // A remote's HEAD that is a link, then one that is a folder.
  const remoteHead = path.join(dir, '.git/refs/remotes/origin/HEAD');
  for (const make of [() => symlinkSync('refs/remotes/origin/main', remoteHead), () => mkdirSync(remoteHead)]) {
    make();
    same(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], false);
    rmSync(remoteHead, { recursive: true });
  }
  // What should be a folder of the repository and is a file.
  for (const name of ['objects', 'refs']) {
    const at = path.join(dir, '.git', name);
    renameSync(at, `${at}-kept`);
    writeFileSync(at, '');
    for (const args of [['remote'], ['rev-parse', '--show-toplevel']]) same(args, false);
    rmSync(at);
    renameSync(`${at}-kept`, at);
  }
  const headText = readFileSync(path.join(dir, '.git/HEAD'), 'utf8');
  rmSync(path.join(dir, '.git/HEAD'));
  symlinkSync('refs/heads/main', path.join(dir, '.git/HEAD'));
  for (const args of [['symbolic-ref', '--quiet', 'HEAD'], ['worktree', 'list', '--porcelain']]) same(args, false);
  rmSync(path.join(dir, '.git/HEAD'));
  writeFileSync(path.join(dir, '.git/HEAD'), headText);
  // An answer longer than the call takes is cut by git's own run.
  for (const [maxBuffer, quick] of [[3, true], [2, false]]) assert.equal(start([...GATE_CONFIG, 'show', `${first}:a.txt`, '--'], dir, {}, { maxBuffer }).quick, quick);
  // A git folder that names another one for what they share.
  writeFileSync(path.join(dir, '.git/commondir'), '.\n');
  same(['remote'], false);
  rmSync(path.join(dir, '.git/commondir'));
  // A name that is no UTF-8, as git gives its bytes.
  const blob = truth(dir, 'rev-parse', `${first}:a.txt`).trim();
  // process-proof: only git's own mktree makes a tree whose name no file on this disk can have
  const odd = spawnSync('git', ['mktree', '-z'], { cwd: dir, input: Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), Buffer.from([0x66, 0xff, 0])]), encoding: 'utf8' }).stdout.trim();
  const named = truth(dir, 'commit-tree', '-m', 'odd', odd).trim();
  same(['ls-tree', '-r', '--name-only', '-z', named], false);
  truth(dir, 'tag', '-a', '-m', 'note', 'v1', first);
  same(['rev-parse', '--verify', '--quiet', 'refs/tags/v1^{commit}'], false);
  truth(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  for (const args of [['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD^{commit}']]) same(args, false);
  truth(dir, 'worktree', 'add', '-q', '--detach', path.join(base, 'two'));
  same(['worktree', 'list', '--porcelain'], false);
  same(['rev-parse', '--show-toplevel'], false, path.join(base, 'two'));
  truth(dir, 'config', '--add', 'remote.origin.url', 'https://github.com/acme/second.git');
  same(['remote', 'get-url', '--all', 'origin'], false);
  truth(dir, 'config', '--unset-all', 'remote.origin.url');
  truth(dir, 'switch', '-q', '--detach', second);
  truth(dir, 'worktree', 'remove', path.join(base, 'two'));
  for (const args of [['worktree', 'list', '--porcelain'], ['symbolic-ref', '--quiet', 'HEAD']]) same(args);
  truth(dir, 'gc', '-q');
  same(['show', `${first}:a.txt`, '--'], false);
});
