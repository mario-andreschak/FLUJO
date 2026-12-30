'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const path = require('node:path');

const { getEnvironmentData } = require('node:worker_threads');

if (!globalThis.__flujoDiskWithoutCapitalsInstalled) {
  globalThis.__flujoDiskWithoutCapitalsInstalled = true;

  const origReaddirSync = fs.readdirSync.bind(fs);
  const origExistsSync = fs.existsSync.bind(fs);
  const origLstatSync = fs.lstatSync.bind(fs);
  const origRenameSync = fs.renameSync.bind(fs);
  const origFspRename = fsp.rename.bind(fsp);

  const rootOf = () => getEnvironmentData('flujo-ci-root') || undefined;

  function insideRoot(resolved, root) {
    return Boolean(
      root && (
        resolved === root
        || resolved.startsWith(root + path.sep)
        || resolved.toLowerCase() === root.toLowerCase()
        || resolved.toLowerCase().startsWith(root.toLowerCase() + path.sep)
      ),
    );
  }

  function actualPath(input) {
    if (typeof input !== 'string') return input;
    const root = rootOf();
    if (!root) return input;
    const resolved = path.resolve(input);
    if (!insideRoot(resolved, root)) return input;
    const rest = resolved.slice(root.length).split(path.sep).filter(Boolean);
    let current = root;
    for (let i = 0; i < rest.length; i += 1) {
      const wanted = rest[i];
      let names;
      try { names = origReaddirSync(current); } catch { return path.join(current, ...rest.slice(i)); }
      const exact = names.includes(wanted) ? wanted : names.find(name => name.toLowerCase() === wanted.toLowerCase());
      if (!exact) return path.join(current, ...rest.slice(i));
      current = path.join(current, exact);
    }
    return current;
  }

  function planRename(from, to) {
    const root = rootOf();
    if (!root || typeof from !== 'string' || typeof to !== 'string') return { src: from, dst: to };
    const resolvedFrom = path.resolve(from), resolvedTo = path.resolve(to);
    if (!insideRoot(resolvedFrom, root) && !insideRoot(resolvedTo, root)) return { src: from, dst: to };
    const src = actualPath(from);
    const dstDir = actualPath(path.dirname(to));
    const dst = path.join(dstDir, path.basename(to));
    const existing = actualPath(to);
    if (src !== dst && src.toLowerCase() === dst.toLowerCase()) {
      let stat;
      try { stat = origLstatSync(src); } catch { stat = undefined; }
      if (stat?.isDirectory()) {
        const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`);
        error.code = 'EPERM';
        throw error;
      }
      return { src, dst };
    }
    if (src.toLowerCase() !== dst.toLowerCase() && origExistsSync(existing)) {
      let stat;
      try { stat = origLstatSync(existing); } catch { stat = undefined; }
      if (stat && !stat.isDirectory()) return { src, dst: existing };
    }
    return { src, dst };
  }

  const wrapOneSync = name => {
    const fn = fs[name].bind(fs);
    fs[name] = (target, ...rest) => fn(actualPath(target), ...rest);
  };
  for (const name of [
    'accessSync', 'appendFileSync', 'chmodSync', 'createReadStream', 'createWriteStream',
    'existsSync', 'lstatSync', 'mkdirSync', 'openSync', 'readdirSync', 'readFileSync',
    'readlinkSync', 'rmSync', 'rmdirSync', 'statSync', 'unlinkSync', 'utimesSync', 'writeFileSync',
  ]) wrapOneSync(name);

  const origRealpathSync = fs.realpathSync.bind(fs);
  const origRealpathNative = fs.realpathSync.native.bind(fs.realpathSync);
  const patchedRealpathSync = (target, ...rest) => origRealpathSync(actualPath(target), ...rest);
  patchedRealpathSync.native = (target, ...rest) => origRealpathNative(actualPath(target), ...rest);
  fs.realpathSync = patchedRealpathSync;

  const origRealpathCb = fs.realpath.bind(fs);
  const origRealpathCbNative = fs.realpath.native.bind(fs.realpath);
  const patchedRealpathCb = (target, ...rest) => origRealpathCb(actualPath(target), ...rest);
  patchedRealpathCb.native = (target, ...rest) => origRealpathCbNative(actualPath(target), ...rest);
  fs.realpath = patchedRealpathCb;

  const origSymlinkSync = fs.symlinkSync.bind(fs);
  fs.symlinkSync = (target, linkPath, ...rest) => origSymlinkSync(target, actualPath(linkPath), ...rest);

  for (const name of ['copyFileSync', 'linkSync']) {
    const fn = fs[name].bind(fs);
    fs[name] = (src, dest, ...rest) => fn(actualPath(src), actualPath(dest), ...rest);
  }

  fs.renameSync = (from, to) => {
    const { src, dst } = planRename(from, to);
    return origRenameSync(src, dst);
  };

  for (const name of ['access', 'appendFile', 'chmod', 'lstat', 'mkdir', 'open', 'readdir', 'readFile', 'readlink', 'realpath', 'rm', 'rmdir', 'stat', 'unlink', 'utimes', 'writeFile']) {
    const fn = fsp[name].bind(fsp);
    fsp[name] = (target, ...rest) => fn(actualPath(target), ...rest);
    if (typeof fs[name] === 'function' && name !== 'realpath') {
      const cbFn = fs[name].bind(fs);
      fs[name] = (target, ...rest) => cbFn(actualPath(target), ...rest);
    }
  }

  const origFspSymlink = fsp.symlink.bind(fsp);
  fsp.symlink = (target, linkPath, ...rest) => origFspSymlink(target, actualPath(linkPath), ...rest);

  for (const name of ['copyFile', 'link']) {
    const fn = fsp[name].bind(fsp);
    fsp[name] = (src, dest, ...rest) => fn(actualPath(src), actualPath(dest), ...rest);
  }

  fsp.rename = async (from, to) => {
    const { src, dst } = planRename(from, to);
    return origFspRename(src, dst);
  };
  const origRenameCb = fs.rename.bind(fs);
  fs.rename = (from, to, callback) => {
    let planned;
    try { planned = planRename(from, to); } catch (error) { process.nextTick(() => callback(error)); return; }
    origRenameCb(planned.src, planned.dst, callback);
  };

  syncBuiltinESMExports();
}
