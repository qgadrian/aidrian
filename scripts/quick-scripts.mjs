// Makes the fake programs a test writes, such as a `git` or `gh` of its own, quick to start on macOS.
//
// macOS checks every executable file it has not seen the first time it runs: about 300 ms for a script of one line,
// against 9 ms for each later run. The suite writes such a script, runs it once or twice, and removes it, more than a
// thousand times a run. So a script written here is a symbolic link to one of the two files in known-scripts/, checked
// once per checkout, and its text goes beside it, in `.run/<name>`, which the known file runs. The system still starts
// the path the test wrote, with the same arguments, `$0`, and exit status.
//
// Covered: `writeFileSync` with an executable mode, and `chmodSync` that makes a written file executable, for a program in
// PROGRAMS whose text starts with exactly `#!/bin/sh` or this node. Left as plain files: any other name, such as a git hook
// or a fixture's own script, which a test may copy; a file in a repository, where git would record the link; and a node
// script that reads its own path, which is the text's. Off macOS a first run costs nothing more, so every write is plain
// there, and with AIDRIAN_TEST_SCRIPTS=real.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const KNOWN = path.join(import.meta.dirname, 'known-scripts');
const BY_LINE = new Map([['#!/bin/sh', path.join(KNOWN, 'sh')], [`#!${process.execPath}`, path.join(KNOWN, 'node')], ['#!/usr/bin/env node', path.join(KNOWN, 'node')]]);
const FILES = new Set(BY_LINE.values());
const PROGRAMS = new Set(['aidrian', 'bwrap', 'cc', 'claude', 'codex', 'gh', 'git', 'opencode', 'security', 'socat']);
const READS_ITS_PATH = /\bimport\b|require\(['"]\.|__dirname|__filename|argv\[1\]/u;

// Whether `file` lies in a repository or in a `.git` folder.
function inRepository(file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (path.basename(dir) === '.git' || fs.existsSync(path.join(dir, '.git'))) return true;
  }
  return false;
}

const besideOf = (file) => path.join(path.dirname(file), '.run', path.basename(file));
// The known files' own mode: a script of any other mode, such as 0700, is a plain file, so it reads as the test set it.
const MODE = 0o755;
const executable = (mode) => typeof mode === 'number' && (mode & 0o7777) === MODE;

export function installQuickScripts({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'darwin' || env.AIDRIAN_TEST_SCRIPTS === 'real') return;
  const { chmodSync, writeFileSync } = fs;
  const linked = (file) => {
    try {
      return FILES.has(fs.readlinkSync(file));
    } catch {
      return false;
    }
  };
  // Writes `text` as a link to the known file for its first line, and says whether it did.
  const link = (file, text) => {
    const known = BY_LINE.get(text.slice(0, text.indexOf('\n')));
    if (!known || !PROGRAMS.has(path.basename(file)) || inRepository(file)) return false;
    if (path.basename(known) === 'node' && READS_ITS_PATH.test(text)) return false;
    fs.mkdirSync(path.dirname(besideOf(file)), { recursive: true });
    writeFileSync(besideOf(file), text);
    fs.rmSync(file, { force: true });
    fs.symlinkSync(known, file);
    return true;
  };
  const written = (file) => {
    try {
      return fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : '';
    } catch {
      return '';
    }
  };
  fs.writeFileSync = function (file, data, options) {
    if (typeof file === 'string') {
      // Never through the link, into the known file. A file written again keeps its mode, so it stays executable.
      const again = linked(file);
      if (again) fs.rmSync(file);
      // A new file takes the mode asked for less the umask, and a file already there keeps its own.
      const fresh = !again && executable(options?.mode) && (process.umask() & MODE) === 0 && !fs.existsSync(file);
      if ((again || fresh) && typeof data === 'string' && link(path.resolve(file), data)) return undefined;
      if (again) {
        writeFileSync.call(this, file, data, options);
        return chmodSync(file, MODE);
      }
    }
    return writeFileSync.call(this, file, data, options);
  };
  fs.chmodSync = function (file, mode) {
    if (typeof file === 'string') {
      if (linked(file)) {
        if (executable(mode)) return undefined;
        // An ordinary file again, as a test makes one no shell may run, or its owner alone.
        const text = fs.readFileSync(besideOf(file), 'utf8');
        fs.rmSync(file);
        writeFileSync(file, text);
        return chmodSync(file, mode);
      }
      if (executable(mode) && link(path.resolve(file), written(file))) return undefined;
    }
    return chmodSync.call(this, file, mode);
  };
  syncBuiltinESMExports();
}
