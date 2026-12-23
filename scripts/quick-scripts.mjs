// Makes the executable scripts a test writes, such as a fake `git` or `gh`, quick to start on macOS.
//
// macOS checks every executable file it has not seen the first time it runs: about 300 ms for a script of one line,
// against 9 ms for each later run. The suite writes such a script, runs it once or twice, and removes it, more than a
// thousand times a run. So a script written here is a symbolic link to one of the two files in known-scripts/, checked
// once per checkout, and its text goes beside it, in `.run/<name>`, which the known file runs. The system still starts
// the path the test wrote, with the same arguments, `$0`, and exit status.
//
// Covered: `writeFileSync` with an executable mode, and `chmodSync` that makes a written file executable, for a text that
// starts with exactly `#!/bin/sh` or this node. Every other write is untouched, and so is every write off macOS, where a
// first run costs nothing more, and with AIDRIAN_TEST_SCRIPTS=real.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const KNOWN = path.join(import.meta.dirname, 'known-scripts');
const BY_LINE = new Map([['#!/bin/sh', path.join(KNOWN, 'sh')], [`#!${process.execPath}`, path.join(KNOWN, 'node')], ['#!/usr/bin/env node', path.join(KNOWN, 'node')]]);
const FILES = new Set(BY_LINE.values());

const besideOf = (file) => path.join(path.dirname(file), '.run', path.basename(file));
const executable = (mode) => typeof mode === 'number' && (mode & 0o111) !== 0;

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
    if (!known) return false;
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
      // Never through the link, into the known file.
      if (linked(file)) fs.rmSync(file);
      if (executable(options?.mode) && typeof data === 'string' && link(path.resolve(file), data)) return undefined;
    }
    return writeFileSync.call(this, file, data, options);
  };
  fs.chmodSync = function (file, mode) {
    if (typeof file === 'string') {
      if (linked(file)) {
        if (executable(mode)) return undefined;
        // An ordinary file again, as a test makes one no shell may run.
        const text = fs.readFileSync(besideOf(file), 'utf8');
        fs.rmSync(file);
        return writeFileSync(file, text, { mode });
      }
      if (executable(mode) && link(path.resolve(file), written(file))) return undefined;
    }
    return chmodSync.call(this, file, mode);
  };
  syncBuiltinESMExports();
}
