import fs from 'node:fs';
import path from 'node:path';

const isThere = (file) => { try { fs.statSync(file); return true; } catch { return false; } };
const isLink = (file) => { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } };

/** The folder, or the one above it, that is a link to a place that is not there, such as a disk that is not connected. */
function brokenLinkIn(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    if (isLink(current) && !isThere(current)) return current;
    if (path.dirname(current) === current) return undefined;
  }
}

/** Behind such a link FLUJO would start without the person's chats, so it does not start. */
export class LinkToNowhereError extends Error {
  constructor(link) {
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    super(`${link} is a link to ${target}, which is not there. Connect that disk, or correct the link, and start FLUJO again. Nothing was changed.`);
    this.name = 'LinkToNowhereError';
    this.link = link;
    this.target = target;
  }
}

/** Makes a folder when it is missing and gives its real place, however many links lead there. */
export function prepareRealFolder(directory) {
  const requested = path.resolve(directory);
  const link = brokenLinkIn(requested);
  if (link) throw new LinkToNowhereError(link);
  fs.mkdirSync(requested, { recursive: true });
  return fs.realpathSync.native(requested);
}
