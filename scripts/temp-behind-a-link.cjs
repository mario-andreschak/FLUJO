'use strict';
/**
 * On a Mac the temp folder is behind a link (/var is /private/var), and on Linux it is not. Code that compares a path with
 * its real path passes on Linux and fails there. Loaded with --require, this gives the script tests such a temp folder on
 * Linux too, so a pull request shows it. Windows needs special rights to make a link and keeps its temp folder.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const place = os.tmpdir();
if (process.platform !== 'win32' && fs.realpathSync(place) === path.resolve(place)) {
  const own = fs.mkdtempSync(path.join(place, 'flujo-temp-link-'));
  fs.mkdirSync(path.join(own, 'real'));
  process.env.TMPDIR = path.join(own, 'temp');
  fs.symlinkSync('real', process.env.TMPDIR);
  process.once('exit', () => fs.rmSync(own, { recursive: true, force: true }));
}
