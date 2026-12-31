/**
 * The worker thread that keeps how files were before a call of a tool changed them, and brings them back.
 * It needs no git and works in every folder. What it does and why: docs/architecture/earlier-files.md.
 *
 * It is plain CommonJS kept as text, because a worker needs a script file or source at run time and
 * the app bundle has no stable path for a `.js` file.
 *
 * Messages (types in earlierFilesWorker.ts):
 *   server -> worker  { type: 'room', most, inCase, oldest?, keepFree, own }   how much may be kept, since when, and FLUJO's own folders
 *   server -> worker  { type: <name of a question>, number, ... }
 *   server -> worker  { type: 'there' }           asks whether this thread still answers
 *   worker -> server  { type: 'opened' }          asks for the room
 *   worker -> server  { type: 'answer', number, answer?, error? }, { type: 'here' }, { type: 'trouble', text }
 */
export const EARLIER_FILES_WORKER_SOURCE = String.raw`'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn, setTimeout: sleep } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');

const { folder: STORE, isAgain: IS_AGAIN } = workerData;
const DATABASE = path.join(STORE, 'files.sqlite');
const CONTENTS = path.join(STORE, 'contents');
/** Given up when the disk is full to the last byte: without any room nothing could be cleared away either. */
const RESERVE = path.join(STORE, 'reserve');
const RESERVE_BYTES = 4 * 1024 * 1024;
/** Larger files lie beside the database. */
const IN_DATABASE = 256 * 1024;
/** Other questions are answered in between. */
const SLICE_MS = 15;
/** The clock of a disk runs in steps. */
const CLOCK_MS = 50;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;

/** Kept only when they are about to be deleted: these hold the history of a project. */
const HISTORY = new Set(['.git', '.hg', '.svn']);
/** Programs fill these again by themselves. */
const REMADE = new Set([
  'node_modules', '.next', '.turbo', '.parcel-cache', '__pycache__', '.venv', 'venv', '.tox',
  '.mypy_cache', '.pytest_cache', '.ruff_cache', '.gradle', '.terraform', '$RECYCLE.BIN', 'System Volume Information', '.Trash', '.Spotlight-V100', '.fseventsd',
]);
const LEFT_OUT = new Set([...HISTORY, ...REMADE]);

const trouble = error => parentPort.postMessage({ type: 'trouble', text: error?.stack ?? String(error) });

// ---------------------------------------------------------------- the database

/** state: how one file was once. seen: how it was at the last look. change: what a call made of it. */
const TABLES = [
  'CREATE TABLE IF NOT EXISTS content(id INTEGER PRIMARY KEY, hash TEXT UNIQUE, size INTEGER NOT NULL, used INTEGER NOT NULL, spare INTEGER NOT NULL, linked INTEGER NOT NULL DEFAULT 0, data BLOB)',
  'CREATE INDEX IF NOT EXISTS content_goes ON content(spare DESC, used, id)',
  'CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, size INTEGER NOT NULL, changed REAL NOT NULL, mode INTEGER NOT NULL, inode TEXT, target TEXT, content INTEGER)',
  'CREATE INDEX IF NOT EXISTS state_content ON state(content) WHERE content IS NOT NULL',
  'CREATE TABLE IF NOT EXISTS folder(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, looked INTEGER)',
  'CREATE TABLE IF NOT EXISTS seen(folder INTEGER NOT NULL, name TEXT NOT NULL, state INTEGER NOT NULL, PRIMARY KEY(folder, name)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS seen_state ON seen(state)',
  'CREATE TABLE IF NOT EXISTS call(id INTEGER PRIMARY KEY, chat TEXT, conversation TEXT, tool_call TEXT, node TEXT, app TEXT, tool TEXT, machine TEXT, folders TEXT NOT NULL, owner INTEGER, began INTEGER NOT NULL, answered INTEGER, ended INTEGER, elsewhere INTEGER NOT NULL, back INTEGER NOT NULL, cut_off INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS call_chat ON call(chat, began)',
  'CREATE INDEX IF NOT EXISTS call_conversation ON call(conversation, began)',
  'CREATE INDEX IF NOT EXISTS call_open ON call(id) WHERE ended IS NULL',
  'CREATE TABLE IF NOT EXISTS change(id INTEGER PRIMARY KEY, call INTEGER NOT NULL, path TEXT NOT NULL, was INTEGER, now INTEGER, named INTEGER NOT NULL, unsure INTEGER NOT NULL, UNIQUE(call, path))',
  'CREATE INDEX IF NOT EXISTS change_path ON change(path)',
  'CREATE INDEX IF NOT EXISTS change_was ON change(was) WHERE was IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS change_now ON change(now) WHERE now IS NOT NULL',
];

let db, statements = new Map(), total = 0, spareTotal = 0;
let room = { most: Infinity, inCase: Infinity, oldest: undefined, keepFree: 0, own: [] };

function openDatabase() {
  fs.mkdirSync(CONTENTS, { recursive: true });
  // It can hold what nobody else on this computer may read.
  fs.chmodSync(STORE, 0o700);
  const opened = new DatabaseSync(DATABASE);
  try {
    opened.function('fold', text => typeof text === 'string' ? text.toLowerCase() : text);
    opened.exec('PRAGMA busy_timeout=5000; PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY');
    for (const table of TABLES) opened.exec(table);
    return opened;
  } catch (error) { opened.close(); throw error; }
}

/** SQLite says so when what is in the file is no database any more. */
const isDamaged = error => [11, 26].includes(error?.errcode & 255);

/** What is damaged stays beside the new store until its room is needed. */
function setAside() {
  const name = path.join(STORE, 'damaged-' + Date.now());
  fs.mkdirSync(name, { recursive: true });
  for (const file of [DATABASE, DATABASE + '-wal', DATABASE + '-shm', CONTENTS]) {
    if (fs.existsSync(file)) fs.renameSync(file, path.join(name, path.basename(file)));
  }
}

function open() {
  if (db) return db;
  try { db = openDatabase(); } catch (error) {
    if (!isDamaged(error)) throw error;
    trouble(error);
    setAside();
    db = openDatabase();
  }
  countContents();
  safely(setReserve);
  return db;
}

function countContents() {
  const sizes = db.prepare('SELECT spare, sum(size) AS size FROM content GROUP BY spare').all();
  total = sizes.reduce((sum, row) => sum + row.size, 0);
  spareTotal = sizes.find(row => row.spare)?.size ?? 0;
}

function letGo() {
  const opened = db;
  db = undefined;
  statements = new Map();
  try { opened?.close(); } catch (error) { trouble(error); }
}

function sql(text) {
  open();
  let statement = statements.get(text);
  if (!statement) statements.set(text, statement = db.prepare(text));
  return statement;
}

let isTogether = false;
/** Everything or nothing, and one write to the disk. */
function together(work) {
  if (isTogether) return work();
  open().exec('BEGIN IMMEDIATE');
  isTogether = true;
  try {
    const answer = work();
    db.exec('COMMIT');
    return answer;
  } catch (error) {
    safely(() => db.exec('ROLLBACK'));
    safely(countContents);
    throw error;
  } finally { isTogether = false; }
}

/** Does one thing after the other and lets other questions be answered in between. */
async function inSlices(things, work) {
  const iterator = things[Symbol.iterator]();
  for (let isDone = false; !isDone;) {
    together(() => {
      const until = Date.now() + SLICE_MS;
      do {
        const next = iterator.next();
        isDone = next.done;
        if (!isDone) work(next.value);
      } while (!isDone && Date.now() < until);
    });
    await nextTurn();
  }
}

// ---------------------------------------------------------------- how a file is

const isGone = error => error.code === 'ENOENT' || error.code === 'ENOTDIR';
const orNothing = read => { try { return read(); } catch (error) { if (isGone(error)) return undefined; throw error; } };
const safely = read => { try { return read(); } catch { return undefined; } };
const milliseconds = nanoseconds => Number(nanoseconds) / 1e6;

/** What stands in folders, as long as one question is looked into. The next one may be about a file that came since. */
let namesIn;
const forgetNames = () => { namesIn = undefined; };
function entriesOf(dir) {
  if (!namesIn) { namesIn = new Map(); setImmediate(forgetNames); }
  if (!namesIn.has(dir)) {
    try { namesIn.set(dir, new Set(fs.readdirSync(dir))); }
    catch (error) { namesIn.set(dir, isGone(error) ? new Set() : null); }
  }
  return namesIn.get(dir);
}

function isSpelledSo(file, leafInode) {
  let inode = leafInode;
  for (let at = path.resolve(file), dir = path.dirname(at); dir !== at; at = dir, dir = path.dirname(at), inode = undefined) {
    const name = path.basename(at), lower = name.toLowerCase(), upper = name.toUpperCase();
    if (lower === upper) continue;
    if (upper.toLowerCase() === lower) {
      const own = inode ?? safely(() => { const s = fs.lstatSync(at, { bigint: true }); return s.dev + ':' + s.ino; });
      const other = own && orNothing(() => fs.lstatSync(path.join(dir, name === lower ? upper : lower), { bigint: true }));
      if (!other || other.dev + ':' + other.ino !== own) continue;
    }
    const entries = entriesOf(dir);
    if (entries && !entries.has(name)) return false;
  }
  return true;
}

/** What stands at a path whose own spelling on the disk is already known. */
function standsAtNow(file) {
  const stat = orNothing(() => fs.lstatSync(file, { bigint: true }));
  if (!stat) return undefined;
  const mode = Number(stat.mode), inode = stat.dev + ':' + stat.ino;
  if (stat.isDirectory()) return { kind: 'folder', size: 0, changed: 0, mode, inode };
  const found = { inode, touched: milliseconds(stat.ctimeNs), born: milliseconds(stat.birthtimeNs) };
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(file);
    return { ...found, kind: 'link', size: Buffer.byteLength(target), changed: 0, mode: 0, target };
  }
  if (!stat.isFile()) return undefined;
  const size = Number(stat.size);
  // Such a file lies in the cloud; reading it would fetch it.
  const isElsewhere = stat.blocks === 0n && size > 4096;
  return { ...found, kind: 'file', size, changed: milliseconds(stat.mtimeNs), mode, isElsewhere };
}

/** What stands at a path now. Nothing for what is neither a file, a link nor a folder. */
function standsAt(file) {
  const now = standsAtNow(file);
  return now && isSpelledSo(file, now.inode) ? now : undefined;
}

const isFolder = file => standsAt(file)?.kind === 'folder';

/** A date that was written to a file comes back a little shorter. */
const isSameTime = (left, right) => Math.abs(left - right) < 0.01;
const isSame = (state, now) => state.kind === now.kind
  && (state.kind === 'folder' || (state.kind === 'link' ? state.target === now.target : state.size === now.size && isSameTime(state.changed, now.changed)));

const stateOf = id => id === null || id === undefined ? undefined : sql('SELECT * FROM state WHERE id=?').get(id);
const newState = ({ kind, size, changed, mode, inode, target }) => Number(
  sql('INSERT INTO state(kind, size, changed, mode, inode, target) VALUES(?,?,?,?,?,?)').run(kind, size, changed, mode, inode ?? null, target ?? null).lastInsertRowid);
/** The file was there, but nobody saw how. */
const unseenState = () => newState({ kind: 'unseen', size: 0, changed: 0, mode: 0 });

const isAsKept = (left, right) => left === right || (left !== undefined && right !== undefined && (left.id === right.id
  || (left.kind === right.kind && (left.kind === 'folder' || (left.kind === 'link' ? left.target === right.target : left.content !== null && left.content === right.content)))));

const contentRow = id => id === null || id === undefined ? undefined : sql('SELECT id, hash, size, spare, linked FROM content WHERE id=?').get(id);
const placeOf = id => path.join(CONTENTS, String(id));

/** Whether what was kept is still what it was: a second name for a file somebody went on writing in is not. */
function isKept(state) {
  if (state.kind !== 'file') return state.kind !== 'unseen';
  const content = contentRow(state.content);
  if (!content || content.hash) return content !== undefined;
  const file = safely(() => fs.statSync(placeOf(content.id)));
  return file !== undefined && (content.linked === 0 || (file.size === state.size && isSameTime(file.mtimeMs, state.changed)));
}

/** What was kept by a second name and still has another one: the next change to the file would change both. */
function isShared(state) {
  const content = contentRow(state.content);
  return content?.linked === 1 && (safely(() => fs.statSync(placeOf(content.id)))?.nlink ?? 0) > 1;
}

const hashOf = data => createHash('sha256').update(data).digest('hex');

/** Whether the file still holds what this state held, also when only its date is another one. */
function holdsStill(state, file, now) {
  if (!state || !now) return !state && !now;
  if (isSame(state, now)) return true;
  if (state.kind !== 'file' || now.kind !== 'file' || state.size !== now.size) return false;
  const hash = contentRow(state.content)?.hash;
  try { return Boolean(hash) && hashOf(fs.readFileSync(file)) === hash; } catch { return false; }
}

// ---------------------------------------------------------------- room

class NoRoom extends Error { code = 'ENOSPC'; }

const freeOnDisk = () => { const { bavail, bsize } = fs.statfsSync(STORE); return bavail * bsize; };
const emptyPages = () => sql('PRAGMA freelist_count').get().freelist_count;
/** The database fills its own empty pages first. */
const freeNow = () => freeOnDisk() + emptyPages() * sql('PRAGMA page_size').get().page_size;

function forget({ id, hash, size, spare }) {
  if (!hash) removeFile(placeOf(id));
  sql('UPDATE state SET content=NULL WHERE content=?').run(id);
  sql('DELETE FROM content WHERE id=?').run(id);
  total -= size;
  if (spare) spareTotal -= size;
}

/** Forgets what is only kept in case and then the oldest, until so many bytes are free or nothing is left. */
function forgetOldest(bytes, oldest = () => sql('SELECT id, hash, size, spare FROM content ORDER BY spare DESC, used, id LIMIT 200').all()) {
  for (let missing = bytes; missing > 0;) {
    const contents = oldest();
    if (contents.length === 0) return;
    for (const content of contents) {
      if (missing <= 0) return;
      forget(content);
      missing -= content.size;
    }
  }
}

/** What is damaged, and the git repositories FLUJO 3.51 and older kept files in. The oldest first. */
const leftovers = () => fs.readdirSync(STORE).filter(name => /^(damaged-\d+|[0-9a-f]{16})$/.test(name)).map(name => path.join(STORE, name))
  .map(folder => ({ folder, at: safely(() => fs.statSync(folder).mtimeMs) ?? 0 })).sort((left, right) => left.at - right.at).map(({ folder }) => folder);

function dropLeftovers() {
  const folders = leftovers();
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
  return folders.length > 0;
}

/** Copies that are being made count as well. */
let underWay = 0;

/** size: of the file. onDisk: how much more of the disk it takes. */
function tooMuchWith(size, onDisk = size) {
  const missing = () => Math.max(total + underWay + size - room.most, room.keepFree + onDisk - freeNow());
  return missing() > 0 && dropLeftovers() ? missing() : missing();
}

/** Whether something of this size can be kept once the oldest is gone. On a short disk that is still what fits into half of the rest. */
const canFit = (size, onDisk = size) => size <= room.most
  && (tooMuchWith(size, onDisk) <= 0 || freeNow() + total - onDisk >= room.keepFree || onDisk <= freeNow() / 2);

/** Clears away the oldest until there is room. isBack: the way back clears away nothing it may still need, only its end does. */
function makeRoom(size, { isSpare = false, isBack = false, onDisk = size } = {}) {
  if (isSpare) return makeSpareRoom(size);
  if (isBack ? size > room.most || onDisk > freeNow() / 2 : !canFit(size, onDisk)) throw new NoRoom();
  if (!isBack) forgetOldest(tooMuchWith(size, onDisk));
}

/** What is only kept in case takes the place of nothing but such copies in folders nobody has worked in since yesterday. */
function makeSpareRoom(size) {
  const missing = () => Math.max(spareTotal + underWay + size - room.inCase, tooMuchWith(size));
  if (missing() > 0) forgetOldest(missing(), () => sql('SELECT id, hash, size, spare FROM content WHERE spare=1 AND used<? ORDER BY used, id LIMIT 200').all(Date.now() - DAY_MS));
  if (missing() > 0) throw new NoRoom();
}

/** Gives empty pages of the database back to the disk, a few at a time. */
async function giveBack() {
  for (let left = emptyPages(), before = Infinity; left > 0 && left < before; before = left, left = emptyPages()) {
    db.exec('PRAGMA incremental_vacuum(500)');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    await nextTurn();
  }
}

/** Nothing can be written any more, not even what says that something is gone. */
const isFull = error => error?.code === 'ENOSPC' || ([10, 13, 14].includes(error?.errcode & 255) && (safely(freeOnDisk) ?? 0) < RESERVE_BYTES);

async function freeFullDisk() {
  letGo();
  fs.rmSync(RESERVE, { force: true });
  dropLeftovers();
  together(() => forgetOldest(tooMuchWith(2 * RESERVE_BYTES)));
  await giveBack();
  setReserve();
}

function setReserve() {
  if (!fs.existsSync(RESERVE) && freeOnDisk() > 2 * RESERVE_BYTES) fs.writeFileSync(RESERVE, Buffer.alloc(RESERVE_BYTES, 1));
}

// ---------------------------------------------------------------- keeping what is in a file

class Moved extends Error {}

function asItWas(file, state) {
  const now = standsAtNow(file);
  if (!now || !isSame(state, now)) throw new Moved(file);
}

function isNeeded(id) {
  const content = contentRow(id);
  if (!content) return;
  sql('UPDATE content SET used=?, spare=0 WHERE id=?').run(Date.now(), id);
  if (content.spare) spareTotal -= content.size;
}

function addContent(state, { hash = null, data = null, isLinked = false, isSpare = false }) {
  const id = Number(sql('INSERT INTO content(hash, size, used, spare, linked, data) VALUES(?,?,?,?,?,?)')
    .run(hash, state.size, Date.now(), isSpare ? 1 : 0, isLinked ? 1 : 0, data).lastInsertRowid);
  total += state.size;
  if (isSpare) spareTotal += state.size;
  return id;
}

const setContent = (state, id) => sql('UPDATE state SET content=? WHERE id=?').run(id, state.id);

function keepSmall(file, state, how) {
  const data = fs.readFileSync(file);
  asItWas(file, state);
  const hash = hashOf(data);
  const known = sql('SELECT id FROM content WHERE hash=?').get(hash);
  if (known) {
    if (!how.isSpare) isNeeded(known.id);
    setContent(state, known.id);
    return;
  }
  makeRoom(state.size, how);
  setContent(state, addContent(state, { hash, data, ...how }));
}

/** The large files being copied, by their state. */
const copying = new Map();

async function keepLarge(file, id, how) {
  while (copying.has(id)) await copying.get(id).catch(() => undefined);
  if (isKeptFor(stateOf(id), how)) return;
  const copy = copyBeside(file, stateOf(id), how);
  copying.set(id, copy);
  try { await copy; } finally { copying.delete(id); }
}

/** Other questions are answered while it is copied, and what is in the store is always whole. */
async function copyBeside(file, state, how) {
  const part = path.join(CONTENTS, randomUUID());
  const isLinked = how.isGoing === true && canLink(file, part);
  try {
    together(() => makeRoom(state.size, { ...how, onDisk: isLinked ? 0 : state.size }));
    underWay += state.size;
    try {
      if (!isLinked) await fs.promises.copyFile(file, part, fs.constants.COPYFILE_FICLONE);
    } finally { underWay -= state.size; }
    asItWas(file, state);
    together(() => {
      const before = contentRow(stateOf(state.id)?.content);
      const content = addContent(state, { ...how, isLinked });
      fs.renameSync(part, placeOf(content));
      setContent(state, content);
      if (before) forget(before);
    });
  } finally { removeFile(part); }
}

function canLink(file, place) {
  try { fs.linkSync(file, place); return true; } catch { return false; }
}

/** For a file that is about to go, a second name is enough. Every other change needs a copy of its own. */
function isKeptFor(state, { isGoing = false, isSpare = false }) {
  if (state.kind !== 'file') return true;
  if (!isKept(state) || (!isGoing && isShared(state))) return false;
  if (!isSpare) isNeeded(state.content);
  return true;
}

/**
 * Keeps files: { file, id: its state, isGoing: it is about to be deleted or replaced, isBack: by the way back }. Small ones
 * go into the database in one go, large ones are copied one after the other. Returns the ones that cannot be kept, and why.
 */
async function keepAll(files) {
  const large = [], notKept = [];
  const cannot = (file, error) => {
    if (error.errcode !== undefined) throw error;
    notKept.push({ file, error });
  };
  await inSlices(files, ({ file, id, error, isGoing, isBack }) => {
    if (error) cannot(file, error);
    const state = stateOf(id), how = { isGoing, isBack };
    if (!state || isKeptFor(state, how)) return;
    if (state.size > IN_DATABASE) large.push({ file, id, how });
    else try { keepSmall(file, state, how); } catch (problem) { cannot(file, problem); }
  });
  for (const { file, id, how } of large) await keepLarge(file, id, how).catch(error => cannot(file, error));
  return notKept;
}

/** Keeps small files in case something changes them, as many as there is room for. Returns the large ones. */
async function keepSmallInCase(files) {
  const large = [];
  let hasRoom = true;
  await inSlices(files, one => {
    const state = hasRoom ? stateOf(one.id) : undefined;
    if (state?.kind !== 'file' || isKept(state)) return;
    if (safely(() => standsAtNow(one.file))?.isElsewhere) return;
    if (state.size > IN_DATABASE) large.push(one);
    else try { keepSmall(one.file, state, { isSpare: true }); } catch (error) {
      if (error.errcode !== undefined) throw error;
      hasRoom = !(error instanceof NoRoom);
    }
  });
  return large;
}

let largeInCase = Promise.resolve();
/** One at a time, whatever folder they lie in. What a call itself made of a large file is not copied after every call. */
function keepLargeInCase(files) {
  return largeInCase = largeInCase.then(async () => {
    for (const { file, id } of files) {
      if (sql('SELECT 1 FROM change WHERE now=? AND was IS NOT now LIMIT 1').get(id)) continue;
      await keepLarge(file, id, { isSpare: true }).catch(error => { if (error.errcode !== undefined) throw error; });
    }
  }).catch(trouble);
}

const keepInCase = async files => keepLargeInCase(await keepSmallInCase(files));

// ---------------------------------------------------------------- what was seen last

const folderRow = dir => sql('SELECT id, looked FROM folder WHERE path=?').get(dir);
const folderId = dir => folderRow(dir)?.id ?? Number(sql('INSERT INTO folder(path) VALUES(?)').run(dir).lastInsertRowid);
const seenState = file => sql('SELECT state.* FROM folder JOIN seen ON seen.folder=folder.id AND seen.name=? JOIN state ON state.id=seen.state WHERE folder.path=?').get(path.basename(file), path.dirname(file));
const noteSeen = (file, state) => sql('INSERT INTO seen(folder, name, state) VALUES(?,?,?) ON CONFLICT DO UPDATE SET state=excluded.state').run(folderId(path.dirname(file)), path.basename(file), state);
const noteGone = file => sql('DELETE FROM seen WHERE folder=(SELECT id FROM folder WHERE path=?) AND name=?').run(path.dirname(file), path.basename(file));

/** The state of what stands here now, the known one when nothing changed since the last look. */
function rememberNow(file, now) {
  if (now.kind === 'folder') return newState(now);
  const seen = seenState(file);
  if (seen && isSame(seen, now)) return seen.id;
  const state = newState(now);
  noteSeen(file, state);
  return state;
}

/** The same before a call: what another one changed there until now is still its change. */
function rememberBefore(file, now) {
  const seen = now.kind === 'folder' ? undefined : seenState(file);
  const id = rememberNow(file, now);
  if (seen && seen.id !== id) {
    const difference = { file, was: seen.id, now: id, isKnown: true, touched: now.touched };
    const call = callOf(difference);
    if (call) record(call.id, { ...difference, isUnsure: canBeOfPerson(call, difference) });
  }
  return id;
}

/** Everything below a folder, the folder itself not. */
function* below(folder, leftOut = LEFT_OUT, cannotRead = () => undefined) {
  const waiting = [folder];
  while (waiting.length > 0) {
    const dir = waiting.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (!isGone(error)) cannotRead(dir, error); }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (leftOut.has(entry.name)) continue;
        waiting.push(file);
      }
      yield file;
    }
  }
}

// ---------------------------------------------------------------- a look at a folder

/** The folders a .gitignore names: programs of the project fill them. A single file it names is looked at, it may be the only copy. */
function ignoredFolders(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')).map(line => {
    const name = line.replace(/^!/, '').replace(/\/$/, '');
    const pattern = name.replace(/^\//, '').replace(/[.+^$()|\\{}\[\]]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*|\?/g, sign => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[sign]);
    return { isLeftOut: !line.startsWith('!'), pattern: new RegExp((name.includes('/') ? '^' : '^(?:.*/)?') + pattern + '$') };
  });
}

function isIgnored(folder, rules) {
  let isLeftOut = false;
  for (const { base, patterns } of rules) {
    const name = path.relative(base, folder).split(path.sep).join('/');
    for (const rule of patterns) if (rule.pattern.test(name)) isLeftOut = rule.isLeftOut;
  }
  return isLeftOut;
}

/** A path and everything below it. */
const isIn = column => '(' + column + '=? OR (' + column + '>? AND ' + column + '<?))';
const startOf = root => root.endsWith(path.sep) ? root : root + path.sep;
const rangeOf = root => [root, startOf(root), startOf(root) + '\u{10ffff}'];

/** What the .gitignore files on the way to this folder say. Undefined when nobody looks into it. */
function rulesFor(root, dir) {
  let rules = [], at = root;
  for (const step of path.relative(root, dir).split(path.sep).filter(Boolean)) {
    rules = withRulesOf(at, rules);
    at = path.join(at, step);
    if (isLeftOut(at, rules)) return undefined;
  }
  return rules;
}

function withRulesOf(dir, rules) {
  const text = safely(() => fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'));
  return text ? [...rules, { base: dir, patterns: ignoredFolders(text) }] : rules;
}

const isLeftOut = (folder, rules) => LEFT_OUT.has(path.basename(folder)) || room.own.includes(folder) || isIgnored(folder, rules);

let lastLook = 0;
const anyFolder = { kind: 'folder', size: 0, changed: 0, mode: 0 };

/** Compares a folder with how it was at the last look, and notes how it is now. */
async function look(root, news) {
  if (!orNothing(() => fs.statSync(root))?.isDirectory()) return [];
  return news ? lookWhere(root, news) : lookEverywhere(root);
}

/** One folder without the ones in it. Returns these: isNew says that nobody looked into it before, isMade that it was made since the last look. */
function lookInto({ dir, rules, isMade: isInMade = false }, differences, number) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
    if (!isGone(error)) sql('UPDATE folder SET looked=? WHERE path=? AND looked IS NOT NULL').run(number, dir);
    return [];
  }
  const known = folderRow(dir), isKnown = known !== undefined && known.looked !== null;
  const id = known?.id ?? folderId(dir);
  const before = new Map(known ? sql('SELECT seen.name, state.* FROM seen JOIN state ON state.id=seen.state WHERE seen.folder=?').all(id).map(row => [row.name, row]) : []);
  if (entries.some(entry => entry.name === '.gitignore')) rules = withRulesOf(dir, rules);
  const folders = [];
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isLeftOut(file, rules)) continue;
      const isNew = !folderRow(file), isMade = isNew && (isKnown || isInMade);
      if (isMade) differences.push({ file, was: null, now: newState(anyFolder), isKnown: true });
      folders.push({ dir: file, rules, isNew, isMade });
      continue;
    }
    const was = before.get(entry.name);
    before.delete(entry.name);
    const now = safely(() => standsAtNow(file));
    if (!now || now.kind === 'folder' || (was && isSame(was, now))) continue;
    const state = newState(now);
    sql('INSERT INTO seen(folder, name, state) VALUES(?,?,?) ON CONFLICT DO UPDATE SET state=excluded.state').run(id, entry.name, state);
    differences.push({ file, was: was?.id ?? null, now: state, isKnown: isKnown || was !== undefined, touched: now.touched, born: now.born });
  }
  for (const [name, was] of before) {
    sql('DELETE FROM seen WHERE folder=? AND name=?').run(id, name);
    differences.push({ file: path.join(dir, name), was: was.id, now: null, isKnown: true });
  }
  sql('UPDATE folder SET looked=? WHERE id=?').run(number, id);
  return folders;
}

function folderIsGone({ id, path: dir }, differences) {
  if (isFolder(dir)) return;
  for (const { name, state } of sql('SELECT name, state FROM seen WHERE folder=?').all(id)) differences.push({ file: path.join(dir, name), was: state, now: null, isKnown: true });
  differences.push({ file: dir, was: newState(anyFolder), now: null, isKnown: true });
  sql('DELETE FROM seen WHERE folder=?').run(id);
  sql('DELETE FROM folder WHERE id=?').run(id);
}

async function lookEverywhere(root) {
  const differences = [], number = lastLook = Math.max(Date.now(), lastLook + 1);
  const news = watch(root);
  const waiting = [{ dir: root, rules: [] }];
  while (waiting.length > 0) {
    together(() => { for (const until = Date.now() + SLICE_MS; waiting.length > 0 && Date.now() < until;) waiting.push(...lookInto(waiting.pop(), differences, number)); });
    await nextTurn();
  }
  const notVisited = sql('SELECT id, path FROM folder WHERE path>? AND path<? AND looked<>?').all(...rangeOf(root).slice(1), number);
  await inSlices(notVisited, row => folderIsGone(row, differences));
  if (news) news.isWhole = true;
  endLater(root);
  return differences;
}

/** Only where the system said that something changed. */
async function lookWhere(root, names) {
  const differences = [], number = lastLook = Math.max(Date.now(), lastLook + 1);
  const places = new Set(names.flatMap(name => { const file = path.join(root, name); return [path.dirname(file), file]; }));
  const waiting = [];
  // The last one is looked into first: a new folder is noted from the folder above it, as long as nobody looked into it.
  await inSlices([...places].sort((one, other) => other.length - one.length), place => {
    const now = safely(() => standsAt(place));
    if (!now) for (const row of sql('SELECT id, path FROM folder WHERE ' + isIn('path')).all(...rangeOf(place))) folderIsGone(row, differences);
    if (now?.kind !== 'folder') return;
    const isNew = !folderRow(place), rules = rulesFor(root, place);
    if (rules) waiting.push({ dir: place, rules, isDeep: isNew && place !== root });
  });
  const visited = [];
  while (waiting.length > 0) {
    together(() => {
      for (const until = Date.now() + SLICE_MS; waiting.length > 0 && Date.now() < until;) {
        const one = waiting.pop();
        visited.push(one.dir);
        waiting.push(...lookInto(one, differences, number).filter(({ isNew }) => isNew || one.isDeep).map(folder => ({ ...folder, isDeep: true })));
      }
    });
    await nextTurn();
  }
  for (const dir of visited) {
    const entries = entriesOf(dir);
    if (!entries) continue;
    const prefix = startOf(dir);
    const gone = sql('SELECT id, path FROM folder WHERE path>? AND path<?').all(...rangeOf(dir).slice(1))
      .filter(({ path: sub }) => !entries.has(sub.slice(prefix.length).split(path.sep)[0]));
    if (gone.length > 0) await inSlices(gone, row => folderIsGone(row, differences));
  }
  return differences;
}


// ---------------------------------------------------------------- what the system says

/** Here the system itself says what changed below a folder, so that a large one is looked through once and not before and after each command. */
const SAYS_WHAT_CHANGED = process.platform === 'win32' || process.platform === 'darwin';
const NEWS_COME_AFTER_MS = process.platform === 'win32' ? 20 : 150;
/** The folders above one that is watched cannot be renamed on Windows, so this ends soon after the work there. */
const WATCHED_FOR_MS = process.platform === 'win32' ? 5000 : 60000;
/** root -> { names, isWhole, watcher, ending } */
const watched = new Map();

function watch(root) {
  stopWatching(root);
  // Other computers do not say everything that happens on their disks.
  if (!SAYS_WHAT_CHANGED || safely(() => fs.realpathSync.native(root))?.startsWith('\\\\')) return undefined;
  const news = { names: new Set(), isWhole: false };
  try {
    news.watcher = fs.watch(root, { recursive: true, persistent: false }, (_what, name) => {
      if (name === null || news.names.size > 10000) stopWatching(root);
      else if (!name.split(path.sep).some(step => LEFT_OUT.has(step))) news.names.add(name);
    });
    news.watcher.on('error', () => stopWatching(root));
  } catch { return undefined; }
  watched.set(root, news);
  return news;
}

function stopWatching(root) {
  const news = watched.get(root);
  watched.delete(root);
  clearTimeout(news?.ending);
  news?.watcher.close();
}

function stopWatchingBelow(folder) {
  if (watched.size === 0) return;
  const folded = folder.toLowerCase(), prefix = startOf(folder).toLowerCase();
  for (const root of [...watched.keys()]) {
    if (root.toLowerCase() === folded || root.toLowerCase().startsWith(prefix)) stopWatching(root);
  }
}

function endLater(root) {
  const news = watched.get(root);
  if (!news) return;
  clearTimeout(news.ending);
  news.ending = setTimeout(() => isGoingOnIn(root) ? endLater(root) : stopWatching(root), WATCHED_FOR_MS).unref();
}

/** What changed since the last look. Undefined when only a whole look can tell. */
async function newsOf(root) {
  if (!watched.get(root)?.isWhole) return undefined;
  await sleep(NEWS_COME_AFTER_MS);
  const news = watched.get(root);
  if (!news?.isWhole) return undefined;
  endLater(root);
  const names = [...news.names];
  news.names.clear();
  return names;
}
const isGoingOnIn = root => [...going.values()].some(call => call.folders.includes(root));

const refreshed = new Map();

/** The files of a folder FLUJO does not keep yet, the small ones first. */
function notKeptIn(root) {
  if (Date.now() - (refreshed.get(root) ?? 0) > HOUR_MS) {
    refreshed.set(root, Date.now());
    sql('UPDATE content SET used=? WHERE spare=1 AND id IN (SELECT state.content FROM folder JOIN seen ON seen.folder=folder.id JOIN state ON state.id=seen.state WHERE ' + isIn('folder.path') + ')')
      .run(Date.now(), ...rangeOf(root));
  }
  return sql("SELECT folder.path AS dir, seen.name, state.id FROM folder JOIN seen ON seen.folder=folder.id JOIN state ON state.id=seen.state WHERE state.kind='file' AND state.content IS NULL AND "
    + isIn('folder.path') + ' ORDER BY state.size, state.changed DESC').all(...rangeOf(root)).map(({ dir, name, id }) => ({ file: path.join(dir, name), id }));
}

/** Of each folder one look at a time, and one that waits for it. large: files that are copied in case only once a call can change them. */
const looks = new Map();
function looksAt(root) {
  if (!looks.has(root)) looks.set(root, { running: undefined, next: undefined, keepingSmall: Promise.resolve(), keeping: undefined, large: [], isWorkedIn: false });
  return looks.get(root);
}

/** A look that begins after now. What it finds belongs to the calls that go on there. */
function lookAnew(root) {
  const at = looksAt(root);
  const run = async () => {
    at.next = undefined;
    const news = await newsOf(root);
    const found = await look(root, news);
    await belongsToCalls(found);
    if (!news) at.large = [];
    const files = news ? found.filter(({ now }) => now !== null).map(({ file, now }) => ({ file, id: now })) : notKeptIn(root);
    at.keepingSmall = at.keepingSmall.then(async () => { at.large.push(...await keepSmallInCase(files)); }).catch(trouble);
    at.keeping = at.keepingSmall.then(() => at.isWorkedIn ? keepLargeInCase(at.large.splice(0)) : undefined);
  };
  const start = () => at.running = run().finally(() => { if (!at.next) at.running = undefined; });
  if (!at.running) return start();
  return at.next ??= at.running.catch(() => undefined).then(start);
}

// ---------------------------------------------------------------- calls

/** The calls that go on: id -> { began, answered?, folders, hasLooked, isAfter, isCutOff? } */
const going = new Map();

const sameFile = ({ inode, size, changed }) => inode + ' ' + size + ' ' + Math.round(changed);
const sameDate = ({ size, changed }) => size + ' ' + Math.round(changed);

/** The same file under another name keeps its state, so that it comes back by getting its name again. */
async function pairMoves(differences) {
  const added = differences.filter(({ was, now }) => was === null && now !== null);
  if (added.length === 0) return;
  const removed = [...differences.filter(({ was, now }) => was !== null && now === null), ...goneBefore()];
  const hasBelow = (list, dir) => { const prefix = startOf(dir); return list.some(({ file }) => file.startsWith(prefix)); };
  const byInode = new Map(), byDate = new Map(), oldLinks = [], oldFolders = [];
  const goes = old => {
    const state = stateOf(old.was);
    if (!state) return;
    old.state = state;
    if (state.kind === 'link') { oldLinks.push(old); return; }
    if (state.kind === 'folder') { if (!hasBelow(removed, old.file)) oldFolders.push(old); return; }
    if (state.kind !== 'file') return;
    byInode.set(sameFile(state), old);
    if (state.size === 0) return;
    if (byDate.has(sameDate(state))) byDate.get(sameDate(state)).add(old);
    else byDate.set(sameDate(state), new Set([old]));
  };
  const news = new Map();
  await inSlices(removed, goes);
  await inSlices(added, difference => {
    const state = difference.state = stateOf(difference.now);
    if (state.kind === 'file') news.set(sameDate(state), (news.get(sameDate(state)) ?? 0) + 1);
  });
  await inSlices(added, difference => {
    const { file, state } = difference;
    if (state.kind === 'link') {
      const at = oldLinks.findIndex(one => one.state.target === state.target && (one.state.inode === state.inode || one.file.toLowerCase() === file.toLowerCase()));
      if (at >= 0) { const [old] = oldLinks.splice(at, 1); difference.now = old.was; noteSeen(file, old.was); }
      return;
    }
    if (state.kind === 'folder') {
      if (hasBelow(added, file)) return;
      let at = oldFolders.findIndex(one => Boolean(state.inode) && !state.inode.endsWith(':0') && one.state.inode === state.inode);
      if (at < 0) at = oldFolders.findIndex(one => one.file.toLowerCase() === file.toLowerCase());
      if (at >= 0) { const [old] = oldFolders.splice(at, 1); difference.now = old.was; }
      return;
    }
    if (state.kind !== 'file') return;
    let old = byInode.get(sameFile(state));
    if (!old) {
      const olds = [...byDate.get(sameDate(state)) ?? []];
      old = olds.length === 1 && news.get(sameDate(state)) === 1 ? olds[0] : olds.find(one => path.basename(one.file) === path.basename(file));
      if (!old || (contentRow(old.state.content)?.hash && !holdsStill({ ...old.state, changed: -1 }, file, standsAt(file)))) return;
    }
    byInode.delete(sameFile(old.state));
    byDate.get(sameDate(old.state))?.delete(old);
    difference.now = old.was;
    noteSeen(file, old.was);
  });
}

/** What the calls that go on have already deleted or moved to where nobody has looked yet. */
const goneBefore = () => sql('SELECT path AS file, was FROM change WHERE call IN (SELECT value FROM json_each(?)) AND was IS NOT NULL AND now IS NULL AND NOT EXISTS (SELECT 1 FROM change AS there WHERE there.now=change.was)')
  .all(JSON.stringify([...going.keys()]));

/** What may be the person's own work never takes the place of what the call certainly did. */
function record(call, { file, was, now, isNamed = false, isUnsure = false }) {
  sql('INSERT INTO change(call, path, was, now, named, unsure) VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET now=excluded.now, unsure=max(unsure, excluded.unsure) WHERE excluded.unsure<=unsure OR was IS now')
    .run(call, file, was, now, isNamed ? 1 : 0, isUnsure ? 1 : 0);
  const state = stateOf(was);
  if (state?.content) isNeeded(state.content);
}

/** Whose change it is: of several calls that go on in the folder the last one that had begun by then. */
function callOf({ file, isKnown, now, touched }) {
  const calls = [...going.values()].filter(call => call.folders.some(folder => file.startsWith(startOf(folder))) && (now === null || touched === undefined || (isKnown && call.hasLooked) || touched >= call.began - CLOCK_MS));
  const fitting = calls.filter(call => touched === undefined || (touched >= call.began - CLOCK_MS && touched <= (call.answered ?? Infinity) + CLOCK_MS));
  return (fitting.length > 0 ? fitting : calls).at(-1);
}

/** Once the call has answered only a program it started is at work, and the person may have done it as well; or FLUJO itself was not there. */
const canBeOfPerson = ({ isCutOff, answered, isAfter }, { touched }) => isCutOff === true
  || (answered !== undefined && (touched === undefined ? isAfter : touched > answered + CLOCK_MS));

async function belongsToCalls(differences) {
  if (going.size === 0) return;
  await pairMoves(differences);
  await inSlices(differences, difference => {
    const call = callOf(difference);
    if (!call) return;
    const isNew = difference.now !== null && !difference.isKnown && difference.born >= call.began - CLOCK_MS;
    const was = difference.isKnown || isNew ? difference.was : unseenState();
    record(call.id, { ...difference, was, isUnsure: canBeOfPerson(call, difference) });
  });
}

/** Notes how everything is that a call names, whatever folder it lies in, and says what of it to keep. What is only moved needs no more than that. */
function* asBefore(call, named) {
  const before = (file, how) => {
    try {
      const now = standsAt(file), id = now ? rememberBefore(file, now) : null;
      record(call, { file, was: id, now: id, isNamed: true });
      return { file, now, id: how === 'moved' ? null : id, isGoing: how === 'deleted' || how === 'replaced', isBack: how === 'replaced' };
    } catch (error) {
      if (error.errcode !== undefined) throw error;
      return { file, error };
    }
  };
  for (const { file, how } of named) {
    if (REMADE.has(path.basename(file)) && isFolder(file)) {
      sql('UPDATE call SET elsewhere=1 WHERE id=?').run(call);
      continue;
    }
    for (let above = path.dirname(file); above !== path.dirname(above) && !isFolder(above); above = path.dirname(above)) record(call, { file: above, was: null, now: null, isNamed: true });
    const one = before(file, how);
    yield one;
    if (one.now?.kind === 'folder' && (how === 'deleted' || how === 'moved')) for (const child of below(file, REMADE)) yield before(child, how);
  }
}

/** What became of the files a call named. isUnsure: nobody saw when they changed. */
async function compareNamed(call, isUnsure = false) {
  const rows = sql('SELECT path, was, now FROM change WHERE call=? AND named=1').all(call);
  const differences = [];
  const known = new Set(rows.map(row => row.path));
  const compare = (file, was, last) => {
    let now;
    try { now = standsAt(file); } catch { return; }
    if (!now) {
      if (last !== null) noteGone(file);
      differences.push({ file, was, now: null });
      return;
    }
    const state = stateOf(last), isUnchanged = state !== undefined && isSame(state, now);
    const id = isUnchanged ? last : rememberNow(file, now);
    differences.push({ file, was, now: id });
    if (!isUnchanged && now.kind === 'file' && now.size <= IN_DATABASE) try { keepSmall(file, stateOf(id), { isSpare: true }); } catch (error) { if (error.errcode !== undefined) throw error; }
  };
  await inSlices(rows, ({ path: file, was, now }) => compare(file, was, now));
  const others = JSON.stringify([...going.keys()].filter(id => id !== call));
  for (const { path: file } of rows.filter(row => row.was === null)) {
    if (!isFolder(file)) continue;
    await inSlices(below(file), child => {
      if (known.has(child)) return;
      known.add(child);
      if (sql('SELECT 1 FROM change WHERE path=? AND named=1 AND call IN (SELECT value FROM json_each(?)) LIMIT 1').get(child, others)) return;
      const seen = isFolder(child) ? null : seenState(child)?.id ?? null;
      compare(child, seen, seen);
    });
  }
  await pairMoves(differences);
  await inSlices(differences, difference => record(call, { ...difference, isNamed: true, isUnsure }));
  await separate(call);
}

/** What was kept by a second name because it was about to go, and did not go: only a copy of its own outlives the next change to it. */
async function separate(call) {
  const states = sql('SELECT change.path, state.* FROM change JOIN state ON state.id=change.was JOIN content ON content.id=state.content WHERE change.call=? AND content.linked=1').all(call);
  for (const { path: file, ...state } of states) {
    if (!isShared(state)) continue;
    const now = safely(() => standsAt(file));
    if (now && isSame(state, now)) together(() => forget(contentRow(state.content)));
    else await keepLarge(placeOf(state.content), state.id, {}).catch(error => { if (error.errcode !== undefined) throw error; });
  }
}

/** A file that is as it was is no change. */
const dropUnchanged = call => sql('DELETE FROM change WHERE call=? AND was IS now').run(call);

/** Chats keep the numbers of their calls. One that was given before this store was emptied or damaged never comes again. */
const newNumber = () => Math.max(Date.now(), sql('SELECT coalesce(max(id), 0) + 1 AS next FROM call').get().next);
const beginCall = ({ chat, conversation, toolCall, node, app, tool, machine, folders = [], isElsewhere = false, isBack = false }) => together(() => Number(
  sql('INSERT INTO call(id, chat, conversation, tool_call, node, app, tool, machine, folders, owner, began, elsewhere, back) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    newNumber(), chat ?? null, conversation ?? null, toolCall ?? null, node ?? null, app ?? null, tool ?? null, machine ?? null,
    JSON.stringify(folders), process.pid, Date.now(), isElsewhere ? 1 : 0, isBack ? 1 : 0).lastInsertRowid));

const within = (ms, work) => Promise.race([work, sleep(ms, undefined, { ref: false })]);

/** Before a call: keeps what it names, looks at the folders it can change, and waits for that no longer than the person would notice. */
async function begin(question) {
  const { call, named, folders, wait } = question;
  const id = question.id ??= beginCall({ ...call, folders });
  const notKept = await keepAll(asBefore(id, named));
  const isNew = folders.some(root => !folderRow(root)?.looked);
  let hasLooked = false;
  const looked = Promise.all(folders.map(root => { looksAt(root).isWorkedIn = true; return lookAnew(root); })).then(() => { hasLooked = true; }, trouble);
  const kept = looked.then(() => Promise.all([
    ...folders.map(root => looksAt(root).keeping),
    ...(call.isElsewhere ? [keepInCase(sql('SELECT path AS file, now AS id FROM change WHERE call=? AND now IS NOT NULL').all(id))] : []),
  ])).catch(trouble);
  await within(wait, kept);
  const began = Date.now();
  // What a command deletes in a folder nobody has seen yet is not noticed.
  sql('UPDATE call SET began=?, elsewhere=max(elsewhere, ?) WHERE id=?').run(began, isNew && !hasLooked ? 1 : 0, id);
  going.set(id, { id, began, folders, hasLooked, isAfter: false, chat: call.chat, conversation: call.conversation, machine: call.machine });
  return { id, notKept: notKept.map(({ file }) => file) };
}

/** How many files a call changed, and a sign that is another one when it changed something since. */
const madeBy = call => sql("SELECT count(*) AS count, count(*) || ' ' || total(now) AS sign FROM change WHERE call=?").get(call);

const goesOnAgain = ({ id, began, answered, folders }) => going.set(id, { id, began, answered: answered ?? undefined, folders: JSON.parse(folders), hasLooked: true, isAfter: answered !== null }).get(id);

/** This thread may have been started anew while the call went on. */
function reopened(call) {
  const row = sql('SELECT id, began, answered, folders FROM call WHERE id=?').get(call);
  return row && goesOnAgain(row);
}

/** After a call. goesOn: a program it started still runs, so the folders are looked at again when that has ended. */
async function end(question) {
  const { call, goesOn = false } = question;
  const one = going.get(call) ?? reopened(call);
  if (!one) return { count: 0, isNews: false };
  one.answered ??= Date.now();
  const settle = () => {
    one.isAfter = true;
    if (goesOn) return;
    going.delete(call);
    sql('UPDATE call SET ended=? WHERE id=?').run(Date.now(), call);
  };
  try {
    if (!one.isAfter) {
      await compareNamed(call, one.isCutOff);
      sql('UPDATE call SET answered=? WHERE id=?').run(one.answered, call);
    }
    await Promise.all(one.folders.map(lookAnew));
    dropUnchanged(call);
  } catch (error) {
    if (question.isLast || !canBeHelped(error)) settle();
    throw error;
  }
  settle();
  const { count, sign } = madeBy(call);
  const isNews = sign !== one.told && (count > 0 || one.told !== undefined);
  one.told = sign;
  if (count === 0 && !goesOn) sql('DELETE FROM call WHERE id=? AND elsewhere=0').run(call);
  return { count, isNews };
}

const isAlive = process_ => { try { process.kill(process_, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Calls FLUJO was cut off in: what changed there since may also be the person's. */
async function endCutOff() {
  for (const row of sql('SELECT id, folders, began, answered, owner, back FROM call WHERE ended IS NULL').all()) {
    if (going.has(row.id) || (row.owner === process.pid ? IS_AGAIN : isAlive(row.owner))) continue;
    goesOnAgain(row).isCutOff = true;
    sql('UPDATE call SET cut_off=1 WHERE id=?').run(row.id);
    if (row.back) for (const dir of new Set(sql('SELECT path FROM change WHERE call=?').all(row.id).map(({ path: file }) => path.dirname(file)))) dropHalfDone(dir);
    await end({ call: row.id, isLast: true }).catch(trouble);
  }
}
let cutOffEnded;

// ---------------------------------------------------------------- what changed, and the way back

/** What calls changed that were cut off when FLUJO stopped. */
function cutOff({ conversation, toolCalls }) {
  return sql('SELECT DISTINCT change.path FROM change JOIN call ON call.id=change.call WHERE call.cut_off=1 AND call.conversation=? AND call.tool_call IN (SELECT value FROM json_each(?))')
    .all(conversation, JSON.stringify(toolCalls)).map(({ path: file }) => file);
}

/** What FLUJO 3.51 and older kept of a chat in a git repository. */
function adopt({ call, at, files }) {
  const known = sql('SELECT id FROM call WHERE tool_call=? AND began=?').get(call.toolCall, at);
  if (known) return known.id;
  const stateFrom = kept => {
    if (!kept) return null;
    if (!kept.data) return unseenState();
    const data = Buffer.from(kept.data), hash = hashOf(data);
    const state = stateOf(newState({ kind: 'file', size: data.length, changed: at, mode: kept.mode }));
    const content = sql('SELECT id FROM content WHERE hash=?').get(hash)?.id;
    try {
      if (content === undefined) makeRoom(data.length);
      setContent(state, content ?? addContent(state, { hash, data }));
    } catch (error) { if (!(error instanceof NoRoom)) throw error; }
    return state.id;
  };
  return together(() => {
    const id = beginCall(call);
    sql('UPDATE call SET began=?, answered=?, ended=? WHERE id=?').run(at, at, at, id);
    for (const { path: file, was, now } of files) record(id, { file, was: stateFrom(was), now: stateFrom(now) });
    return id;
  });
}

/** Whether another machine's work still goes on in or around a folder. */
const isOfMachineIn = (folder, one) => one.machine !== undefined && one.folders.some(root => folder === root || folder.startsWith(startOf(root)) || root.startsWith(startOf(folder)));
const isAtWork = ({ folder }) => [...going.values()].some(one => isOfMachineIn(folder, one));

/** A program that a chosen call started may still be at work. */
async function catchUp({ chat, versions = [chat], calls, machine, folder }) {
  const late = [...going.values()].filter(one => one.isAfter
    && (calls?.includes(one.id) || (chat !== undefined && (versions.includes(one.chat) || versions.includes(one.conversation))) || (machine && isOfMachineIn(folder, one))));
  await Promise.all([...new Set(late.flatMap(one => one.folders))].map(lookAnew));
  return late.length > 0;
}

/** Which calls are asked about: of a chat with its helpers since a time, certain ones, or the work of other machines in a folder. */
function chosen({ chat, versions = [chat], since, until, calls, machine, folder, from, apart }) {
  const inChat = '(call.chat IN (SELECT value FROM json_each(?)) OR call.conversation IN (SELECT value FROM json_each(?)))', chats = JSON.stringify(versions);
  if (calls) return ['call.id IN (SELECT value FROM json_each(?))' + (chat === undefined ? '' : ' AND ' + inChat), [JSON.stringify(calls), ...(chat === undefined ? [] : [chats, chats])]];
  if (machine) return ['call.machine IS NOT NULL AND call.id>=? AND ' + isIn('change.path'), [from ?? 0, ...rangeOf(folder)]];
  if (apart) return ['call.chat IS NULL AND call.machine IS NULL', []];
  return [inChat + ' AND call.began>=? AND call.began<=?', [chats, chats, since ?? 0, until ?? Number.MAX_SAFE_INTEGER]];
}

/** A file with what stands there now. other: somebody else's version, how the file is now or how it was between two of the calls. */
function asItStands({ file, chain }) {
  const was = stateOf(chain[0].was), left = stateOf(chain.at(-1).now), now = safely(() => standsAt(file));
  const isChanged = !holdsStill(left, file, now);
  let other;
  if (isChanged) other = now && { ...now, isHere: true };
  else for (let at = chain.length - 1; at > 0 && !other; at--) {
    const earlier = stateOf(chain[at].was);
    if (earlier && !isAsKept(stateOf(chain[at - 1].now), earlier)) other = earlier;
  }
  return { was, left, now, other, isChanged };
}

function moveEdgesOf(rows) {
  const byWas = new Map(), byFolded = new Map(), edges = [];
  for (const row of rows) {
    if (row.now !== null || row.was === null) continue;
    if (byWas.has(row.was)) byWas.get(row.was).push(row);
    else byWas.set(row.was, [row]);
    const folded = row.path.toLowerCase();
    if (byFolded.has(folded)) byFolded.get(folded).push(row);
    else byFolded.set(folded, [row]);
  }
  for (const row of rows) {
    if (row.was !== null || row.now === null) continue;
    const seen = new Set();
    for (const old of byWas.get(row.now) ?? []) {
      seen.add(old);
      edges.push({ fromFile: old.path, file: row.path, calls: [old.call, row.call] });
    }
    const kind = stateOf(row.now)?.kind;
    for (const old of kind ? byFolded.get(row.path.toLowerCase()) ?? [] : []) {
      if (!seen.has(old) && stateOf(old.was)?.kind === kind) {
        edges.push({ fromFile: old.path, file: row.path, calls: [old.call, row.call] });
      }
    }
  }
  return edges;
}

/** What all chosen calls together made of each file, and what stands there now. only: just these files, and where they were before. asBefore: gets those that differ no more. */
async function filesOf(selection, only, asBefore = [], moveEdges = undefined) {
  const [where, values] = chosen(selection);
  const rows = sql('SELECT change.path, change.was, change.now, change.unsure, call.id AS call, call.began, call.back FROM change JOIN call ON call.id=change.call WHERE ' + where
    + (only ? ' AND (change.path IN (SELECT value FROM json_each(?)) OR fold(change.path) IN (SELECT fold(value) FROM json_each(?)) OR change.path IN (SELECT earlier.path FROM change AS earlier JOIN change AS moved ON earlier.was=moved.now WHERE moved.was IS NULL AND moved.path IN (SELECT value FROM json_each(?))))' : '')
    + ' ORDER BY call.began, call.id, change.id').all(...values, ...(only ? [JSON.stringify(only), JSON.stringify(only), JSON.stringify(only)] : []));
  if (moveEdges) moveEdges.push(...moveEdgesOf(rows));
  const chains = new Map();
  for (const row of rows) {
    if (chains.has(row.path)) chains.get(row.path).push(row);
    else chains.set(row.path, [row]);
  }
  const files = [];
  let until = Date.now() + SLICE_MS;
  for (const [file, chain] of chains) {
    if (Date.now() >= until) { await nextTurn(); until = Date.now() + SLICE_MS; }
    const last = chain.at(-1);
    if (isAsKept(stateOf(chain[0].was), stateOf(chain.at(-1).now))) asBefore.push({ path: file, at: last.began, ...(last.back ? { back: last.call } : {}) });
    else files.push({ file, chain, isUnsure: chain.every(row => row.unsure === 1), ...asItStands({ file, chain }) });
  }
  return files;
}

const hasChildIn = (files, folder) => {
  const prefix = startOf(folder);
  return files.some(({ file }) => file.startsWith(prefix));
};

/** from: the file under its earlier name. */
function withMoves(files) {
  const isMovable = (entry, kind) => kind === 'file' || kind === 'link' || (kind === 'folder' && !hasChildIn(files, entry.file));
  const gone = new Map(), goneAll = [];
  for (const entry of files) {
    if (!entry.was || entry.left || !isMovable(entry, entry.was.kind)) continue;
    for (const row of entry.chain) {
      if (row.now !== null || !row.was) continue;
      const state = stateOf(row.was);
      if (!state || !isMovable(entry, state.kind)) continue;
      gone.set(row.was, { entry, row });
      goneAll.push({ entry, row, state });
    }
  }
  const isFrom = new Set();
  const link = (entry, moveRow, found) => {
    entry.from = found.entry;
    entry.moveRow = moveRow;
    entry.fromRow = found.row;
    found.entry.to = entry;
    isFrom.add(found.entry);
  };
  for (const entry of files) {
    if (entry.was || !entry.left || !isMovable(entry, entry.left.kind)) continue;
    const moveRow = entry.chain.find(row => row.was === null && gone.has(row.now));
    const found = moveRow && gone.get(moveRow.now);
    if (found && !isFrom.has(found.entry)) link(entry, moveRow, found);
  }
  for (const entry of files) {
    if (entry.from || entry.was || !entry.left || !isMovable(entry, entry.left.kind)) continue;
    const folded = entry.file.toLowerCase();
    for (const moveRow of entry.chain) {
      if (moveRow.was !== null || moveRow.now === null) continue;
      const now = stateOf(moveRow.now);
      if (!now) continue;
      const candidates = goneAll.filter(one => !isFrom.has(one.entry) && one.state.kind === now.kind && one.entry.file.toLowerCase() === folded);
      const found = candidates.find(one => one.row.call === moveRow.call) ?? candidates.find(one => one.row.began <= moveRow.began);
      if (found) { link(entry, moveRow, found); break; }
    }
  }
  return files.filter(entry => !isFrom.has(entry));
}

const isInHistory = file => path.dirname(file).split(path.sep).some(step => HISTORY.has(step));

const kindOf = ({ from, was, left }) => from ? 'moved' : !was ? 'new' : !left ? 'deleted' : 'changed';
/** A folder matters only when nothing in it says it already. */
function withoutFolders(entries, fileOf, isOfFolder, fromOf = () => undefined) {
  const above = new Set();
  for (const entry of entries) {
    for (const place of [fileOf(entry), fromOf(entry)]) {
      if (place) for (let dir = path.dirname(place); !above.has(dir); dir = path.dirname(dir)) above.add(dir);
    }
  }
  return entries.filter(entry => !isOfFolder(entry) || !above.has(fileOf(entry)));
}

const canComeBack = ({ file, was, now, from }) => from ? holdsStill(from.was, file, now) || isKept(from.was) : !was || isKept(was);

async function list(selection) {
  const goesOn = await catchUp(selection);
  const asBefore = [];
  const files = withoutFolders(
    withMoves(await filesOf(selection, undefined, asBefore)).filter(({ file }) => !isInHistory(file)),
    entry => entry.file,
    ({ was, left }) => (was ?? left).kind === 'folder',
    entry => entry.from?.file,
  );
  const [where, values] = chosen(selection);
  const isElsewhere = selection.folder === undefined && sql('SELECT 1 FROM call WHERE elsewhere=1 AND ' + where + ' LIMIT 1').get(...values) !== undefined;
  return {
    isElsewhere, goesOn, asBefore: asBefore.filter(entry => !isInHistory(entry.path)),
    files: files.map(entry => ({
      path: entry.file, kind: kindOf(entry), ...(entry.from ? { from: entry.from.file } : {}),
      canComeBack: canComeBack(entry), isChangedSince: entry.isChanged, isUnsure: entry.isUnsure,
      isThere: entry.now !== undefined, size: (entry.left ?? entry.was).size, at: entry.chain.at(-1).began,
    })),
  };
}

function textOf(state, file, now) {
  if (!state || state.kind === 'folder') return { size: 0, data: Buffer.alloc(0) };
  if (state.kind === 'link') return { size: state.size, data: Buffer.from(state.target) };
  const content = isKept(state) ? contentRow(state.content) : undefined;
  const from = content?.hash ? undefined : content ? placeOf(content.id) : now && holdsStill(state, file, now) ? file : undefined;
  if (!content && !from) return { size: state.size, isMissing: true };
  if (state.size > 1024 * 1024) return { size: state.size, isLarge: true };
  return { size: state.size, data: content?.hash ? sql('SELECT data FROM content WHERE id=?').get(content.id).data : fs.readFileSync(from) };
}

/** The text of a file before and after each call, the newest first. */
async function steps({ selection, file }) {
  const [entry] = withMoves(await filesOf(selection, [file])).filter(({ file: found }) => found === file);
  if (!entry) return [];
  const fileCalls = new Set(entry.chain.map(row => row.call));
  const allRows = [...(entry.from ? entry.from.chain.filter(row => row !== entry.fromRow && !fileCalls.has(row.call)) : []), ...entry.chain]
    .sort((left, right) => left.began - right.began || left.call - right.call);
  return allRows.map(row => {
    const isMove = row === entry.moveRow;
    const was = stateOf(isMove ? entry.fromRow.was : row.was), left = stateOf(row.now);
    const { node, tool } = sql('SELECT node, tool FROM call WHERE id=?').get(row.call);
    return {
      call: row.call, at: row.began, node, tool, isBack: row.back === 1,
      kind: isMove ? 'moved' : !was ? 'new' : !left ? 'deleted' : 'changed', ...(isMove ? { from: entry.from.file } : {}),
      was: textOf(was, file, entry.now), now: textOf(left, file, entry.now),
    };
  }).reverse();
}

/** How many lines differ is counted from these. Large files are not worth the wait. */
async function texts({ selection, files, changedOnly = false }) {
  const wanted = new Set(files);
  return withMoves(await filesOf(selection, files))
    .filter(({ file, left, from }) => wanted.has(file) && (!changedOnly || !from || !isAsKept(from.was, left)))
    .map(({ file, was, left, now, from }) => ({
      path: file, was: textOf(from ? from.was : was, file, from ? now : undefined), now: textOf(left, file, now),
    }));
}

const HELD = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);

/** A program may hold a file for a moment only. */
async function patiently(work) {
  for (let tries = 0; ; tries++) {
    try { return work(); } catch (error) {
      if (!HELD.has(error.code) || tries === 9) throw error;
      await sleep(100);
    }
  }
}

function makeWritable(file) {
  const stat = safely(() => fs.lstatSync(file));
  if (!stat || stat.isSymbolicLink() || (stat.mode & 0o200) === 0o200) return undefined;
  const before = stat.mode & 0o7777;
  safely(() => fs.chmodSync(file, before | 0o200));
  return before;
}

function removeFile(file) {
  if (process.platform === 'win32') makeWritable(file);
  fs.rmSync(file, { force: true });
  forgetNames();
}

async function withWritableAbove(file, ownFolders, work) {
  if (!ownFolders || ownFolders.size === 0) return work();
  const dirs = [], changed = [];
  for (let dir = path.dirname(file), above = ''; dir !== above; above = dir, dir = path.dirname(dir)) {
    if (ownFolders.has(dir)) dirs.push(dir);
  }
  if (dirs.length === 0) return work();
  try {
    for (let i = dirs.length - 1; i >= 0; i--) {
      const dir = dirs[i], stat = safely(() => fs.lstatSync(dir));
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory() || (stat.mode & 0o700) === 0o700) continue;
      const before = stat.mode & 0o7777;
      safely(() => { fs.chmodSync(dir, before | 0o700); changed.push([dir, before]); });
    }
    return await work();
  } finally {
    for (let i = changed.length - 1; i >= 0; i--) safely(() => fs.chmodSync(changed[i][0], changed[i][1]));
  }
}

const HALF_DONE = /^\.[0-9a-f-]{36}\.flujo$/;
function dropHalfDone(dir) {
  for (const name of safely(() => fs.readdirSync(dir)) ?? []) if (HALF_DONE.test(name)) safely(() => removeFile(path.join(dir, name)));
}

function sameOnDisk(left, right) {
  const one = orNothing(() => fs.lstatSync(left, { bigint: true }));
  const other = one && orNothing(() => fs.lstatSync(right, { bigint: true }));
  if (!one || !other || one.dev !== other.dev || one.ino !== other.ino) return false;
  const oneDir = orNothing(() => fs.statSync(path.dirname(left), { bigint: true }));
  const otherDir = oneDir && orNothing(() => fs.statSync(path.dirname(right), { bigint: true }));
  if (!oneDir || !otherDir || oneDir.dev !== otherDir.dev || oneDir.ino !== otherDir.ino) return false;
  const leftName = path.basename(left), rightName = path.basename(right);
  if (leftName === rightName) return true;
  if (one.ino === 0n && leftName.toLowerCase() !== rightName.toLowerCase()) return false;
  const entries = entriesOf(path.dirname(left));
  return !(entries && entries.has(leftName) && entries.has(rightName));
}

async function renamePath(from, to) {
  stopWatchingBelow(from);
  forgetNames();
  if (path.basename(from) !== path.basename(to) && sameOnDisk(from, to)) {
    const hop = path.join(path.dirname(to), '.' + randomUUID() + '.flujo');
    await patiently(() => fs.renameSync(from, hop));
    try { await patiently(() => fs.renameSync(hop, to)); }
    catch (error) { safely(() => fs.renameSync(hop, from)); forgetNames(); throw error; }
    forgetNames();
    return;
  }
  await patiently(() => fs.renameSync(from, to));
  forgetNames();
}

async function ensureLeafSpelling(file) {
  forgetNames();
  const names = entriesOf(path.dirname(file));
  const wanted = path.basename(file);
  if (!names || names.has(wanted)) return;
  const current = [...names].find(name => name.toLowerCase() === wanted.toLowerCase());
  if (current && sameOnDisk(path.join(path.dirname(file), current), file)) {
    await renamePath(path.join(path.dirname(file), current), file);
  }
}

/** Puts a state somewhere, in one step. elsewhere: a file that still holds it. False when it is not kept any more. */
async function put(file, state, elsewhere, ownFolders) {
  if (state.kind === 'folder') {
    return withWritableAbove(file, ownFolders, () => {
      fs.mkdirSync(file, { recursive: true });
      forgetNames();
      if (state.mode) safely(() => fs.chmodSync(file, state.mode & 0o7777));
      return true;
    });
  }
  const isInStore = isKept(state), content = contentRow(state.content);
  if (!isInStore && !elsewhere) return false;
  return withWritableAbove(file, ownFolders, async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    forgetNames();
    const beside = path.join(path.dirname(file), '.' + randomUUID() + '.flujo');
    try {
      if (state.kind === 'link') {
        const leadsTo = safely(() => fs.statSync(path.resolve(path.dirname(file), state.target)));
        fs.symlinkSync(state.target, beside, leadsTo?.isDirectory() ? 'junction' : 'file');
      } else {
        if (isInStore && content.hash) fs.writeFileSync(beside, sql('SELECT data FROM content WHERE id=?').get(content.id).data);
        else await copyOrLink(isInStore ? content : undefined, isInStore ? placeOf(content.id) : elsewhere, beside);
        if (process.platform === 'win32') makeWritable(beside);
        fs.utimesSync(beside, state.changed / 1000, state.changed / 1000);
        fs.chmodSync(beside, state.mode & 0o7777);
      }
      const before = process.platform === 'win32' ? makeWritable(file) : undefined;
      try {
        await patiently(() => fs.renameSync(beside, file));
        await ensureLeafSpelling(file);
      } catch (error) {
        if (before !== undefined) safely(() => fs.chmodSync(file, before));
        throw error;
      }
      return true;
    } finally { removeFile(beside); }
  });
}

/** On a full disk a second name for what is kept does as well: whatever changes the file next makes it a copy first. */
async function copyOrLink(content, from, beside) {
  try { await fs.promises.copyFile(from, beside, fs.constants.COPYFILE_FICLONE); } catch (error) {
    if (error.code !== 'ENOSPC' || !content) throw error;
    fs.rmSync(beside, { force: true });
    fs.linkSync(from, beside);
    sql('UPDATE content SET linked=1 WHERE id=?').run(content.id);
  }
}

/** Beside "Letter.txt" the earlier one is called "Letter (2026-12-26 14.30).txt". */
function nameBeside(file, { changed }) {
  const at = new Date(changed || Date.now()), two = number => String(number).padStart(2, '0');
  const time = at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()) + ' ' + two(at.getHours()) + '.' + two(at.getMinutes());
  const { dir, name, ext } = path.parse(file);
  for (let count = 1; ; count++) {
    const beside = path.join(dir, name + ' (' + time + (count > 1 ? ', ' + count : '') + ')' + ext);
    if (!fs.existsSync(beside)) return beside;
  }
}

const isWayBackOf = ({ chat, versions = [] }, call) => call !== undefined
  && sql('SELECT 1 FROM call WHERE id=? AND back=1 AND chat IN (SELECT value FROM json_each(?))').get(call, JSON.stringify([chat, ...versions])) !== undefined;

/** Files come back first, then what was new goes, and at last the folders that are empty then. */
const orderOf = ({ was, left }) => !was ? left?.kind === 'folder' ? 2 : 1 : 0;

function reach(starts, nextOf) {
  const seen = new Set(starts), queue = [...seen];
  while (queue.length > 0) {
    for (const next of nextOf.get(queue.pop()) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  }
  return seen;
}

function graphOf(edges) {
  const forward = new Map(), backward = new Map();
  const add = (map, from, to) => { if (map.has(from)) map.get(from).push(to); else map.set(from, [to]); };
  for (const { fromFile, file } of edges) { add(forward, fromFile, file); add(backward, file, fromFile); }
  return { forward, backward };
}

/**
 * Makes files what they were before the chosen calls. What somebody else made of a file since stays, and the earlier
 * state lies beside it. The way back is a change like every other, so it can be taken back too. again: an earlier way
 * back of the same chat these files belong to as well, because they stayed then.
 */
async function bringBack(question) {
  const { selection, paths, allowed, isAll, again, call } = question;
  await catchUp(selection);
  const selectionEdges = [];
  const all = withMoves(await filesOf(selection, undefined, undefined, selectionEdges));
  const backId = selection.calls && selection.chat
    ? sql('SELECT min(id) AS id FROM call WHERE back=1 AND id IN (SELECT value FROM json_each(?))').get(JSON.stringify(selection.calls))?.id
    : undefined;
  let forwardPairs = [];
  if (backId !== null && backId !== undefined) {
    const chats = JSON.stringify(selection.versions ?? [selection.chat]);
    forwardPairs = sql('SELECT DISTINCT earlier.path AS fromFile, moved.path AS file FROM change AS earlier JOIN change AS moved ON (earlier.was=moved.now OR (fold(earlier.path)=fold(moved.path) AND (SELECT kind FROM state WHERE id=earlier.was)=(SELECT kind FROM state WHERE id=moved.now))) JOIN call AS c1 ON c1.id=earlier.call JOIN call AS c2 ON c2.id=moved.call WHERE earlier.now IS NULL AND moved.was IS NULL AND c1.back=0 AND c2.back=0 AND c1.id<? AND c2.id<? AND (c1.chat IN (SELECT value FROM json_each(?)) OR c1.conversation IN (SELECT value FROM json_each(?))) AND (c2.chat IN (SELECT value FROM json_each(?)) OR c2.conversation IN (SELECT value FROM json_each(?)))')
      .all(backId, backId, chats, chats, chats, chats)
      .map(pair => ({ ...pair, calls: [] }));
  }
  let asked = paths;
  if (paths && forwardPairs.length > 0) {
    const restored = all.filter(({ was, left }) => !was && left).map(({ file }) => file);
    const removed = new Set(all.filter(({ was, left }) => was && !left).map(({ file }) => file));
    if (restored.length > 0 && removed.size > 0) {
      const { forward } = graphOf(forwardPairs);
      const matchesPath = target => paths.includes(target) || paths.some(folder => target.startsWith(startOf(folder)));
      const inReach = target => !allowed || allowed.includes(target);
      const linked = [];
      for (const fromFile of restored) {
        if (!inReach(fromFile)) continue;
        for (const file of reach([fromFile], forward)) {
          if (removed.has(file) && inReach(file) && (matchesPath(file) || matchesPath(fromFile))) linked.push(fromFile, file);
        }
      }
      if (linked.length > 0) asked = [...new Set([...paths, ...linked])];
    }
  }
  const matches = target => asked.includes(target) || asked.some(folder => target.startsWith(startOf(folder)));
  const matchedPlaces = asked && [...new Set([
    ...asked,
    ...all.filter(({ file, from }) => matches(file) || (from !== undefined && matches(from.file)))
      .flatMap(entry => entry.from ? [entry.file, entry.from.file] : [entry.file]),
  ])];
  const isWanted = ({ file, from, was, left }) => matches(file) || (from !== undefined && matches(from.file))
    || ((!was || !left) && (was ?? left)?.kind === 'folder' && matchedPlaces.some(one => one.startsWith(startOf(file))));
  const ownFolders = new Set(all.flatMap(entry => entry.from ? [entry, entry.from] : [entry])
    .filter(({ was, left }) => { const folder = left ?? was; return folder?.kind === 'folder' && (folder.mode & 0o700) !== 0o700; })
    .map(({ file }) => file));
  const isSure = entry => !entry.isUnsure && !entry.from?.isUnsure;
  const inReach = allowed && new Set(allowed);
  const unsure = isAll ? all.filter(entry => !isSure(entry) && (!inReach || inReach.has(entry.file))) : [];
  const wanted = all.filter(entry => asked ? isWanted(entry) : isSure(entry))
    .flatMap(entry => entry.from ? [entry, entry.from] : [entry]);
  wanted.sort((left, right) => orderOf(left) - orderOf(right) || (orderOf(left) === 2 ? right.file.length - left.file.length : left.file.length - right.file.length));
  const id = question.id ??= isWayBackOf(selection, again) ? again : beginCall({ ...call, isBack: true });
  await inSlices(wanted, entry => {
    entry.standing = asItStands(entry);
    if (entry.was) isNeeded(entry.was.content);
  });
  const going = wanted.filter(({ was, standing }) => !was && standing.now && !standing.other);
  const restoredFiles = [], wantedFolders = new Set();
  const context = { ownFolders, going, restoredFiles, wantedFolders };
  const results = [], lost = new Set();
  for (const entry of wanted) {
    const { file, chain, from, was, left } = entry;
    if (from && from.outcome !== 'back' && from.outcome !== 'beside') entry.outcome = from.outcome;
    else if (!was && lost.has(left.inode)) entry.outcome = 'notKept';
    else Object.assign(entry, await bringFileBack(id, entry, context).catch(error => {
      if (error.errcode !== undefined) throw error;
      if (!HELD.has(error.code) && error.code !== 'ENOSPC') trouble(error);
      return { outcome: error.code === 'ENOSPC' ? 'noRoom' : 'held' };
    }));
    if (entry.outcome === 'notKept' && was?.inode) lost.add(was.inode);
    results.push({ path: file, outcome: entry.outcome, ...(entry.beside ? { beside: entry.beside } : {}), calls: chain.map(row => row.call), isFolder: (was ?? left).kind === 'folder' });
    await nextTurn();
  }
  const renamed = [];
  for (const folder of [...wantedFolders].sort((left, right) => left.length - right.length)) {
    if (isFolder(folder)) continue;
    const names = entriesOf(path.dirname(folder));
    const current = names && [...names].find(name => name.toLowerCase() === path.basename(folder).toLowerCase());
    const from = current && path.join(path.dirname(folder), current);
    const folded = from?.toLowerCase(), prefix = from && startOf(from).toLowerCase();
    if (from && sameOnDisk(from, folder) && going.some(one => one.file.toLowerCase() === folded || one.file.toLowerCase().startsWith(prefix))) {
      if (!renamed.some(above => folder.startsWith(startOf(above)))) {
        await noteFolderMove(id, from, folder, restoredFiles, wantedFolders);
      }
      try {
        await withWritableAbove(from, ownFolders, () => renamePath(from, folder));
        renamed.push(folder);
      } catch (error) {
        if (error.errcode !== undefined) throw error;
        if (!HELD.has(error.code) && error.code !== 'ENOSPC') trouble(error);
        const outcome = error.code === 'ENOSPC' ? 'noRoom' : 'held';
        for (const result of results) if (result.isFolder && (result.path === folder || result.path === from)) result.outcome = outcome;
      }
    }
  }
  if (selection.chat) {
    const chats = JSON.stringify(selection.versions ?? [selection.chat]);
    const aboveGone = new Set();
    for (const { file } of wanted) {
      if (!isFolder(path.dirname(file))) continue;
      for (let dir = path.dirname(file); dir !== path.dirname(dir) && !wantedFolders.has(dir); dir = path.dirname(dir)) aboveGone.add(dir);
    }
    for (const dir of [...aboveGone].sort((left, right) => right.length - left.length)) {
      if (!isFolder(dir) || entriesOf(dir)?.size !== 0) continue;
      const last = sql('SELECT change.was, change.now, call.id AS call, call.back FROM change JOIN call ON call.id=change.call WHERE change.path=? AND call.id<? AND (call.chat IN (SELECT value FROM json_each(?)) OR call.conversation IN (SELECT value FROM json_each(?))) ORDER BY call.began DESC, call.id DESC, change.id DESC LIMIT 1')
        .get(dir, id, chats, chats);
      if (!last || last.was !== null || last.now === null) continue;
      const isLeftover = backId !== null && backId !== undefined
        ? last.back === 1
        : last.back === 0 && Boolean(sql('SELECT 1 FROM call WHERE back=1 AND id>? AND id<? AND (chat IN (SELECT value FROM json_each(?)) OR conversation IN (SELECT value FROM json_each(?))) LIMIT 1').get(last.call, id, chats, chats));
      if (!isLeftover) continue;
      await keepBefore(id, dir);
      stopWatchingBelow(dir);
      await withWritableAbove(dir, ownFolders, () => {
        const before = process.platform === 'win32' ? makeWritable(dir) : undefined;
        try { fs.rmdirSync(dir); forgetNames(); } catch (error) {
          if (before !== undefined) safely(() => fs.chmodSync(dir, before));
          if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
        }
      });
    }
  }
  results.push(...unsure.map(({ file, chain, was, left }) => ({ path: file, outcome: 'unsure', calls: chain.map(row => row.call), isFolder: (was ?? left).kind === 'folder' })));
  await compareNamed(id);
  dropUnchanged(id);
  await inSlices(wanted, ({ was, outcome }) => { if (was && (outcome === 'held' || outcome === 'noRoom')) isNeeded(was.content); });
  together(() => forgetOldest(tooMuchWith(0)));
  sql('UPDATE call SET answered=?, ended=? WHERE id=?').run(Date.now(), Date.now(), id);
  const wantedSet = new Set(wanted);
  const bystanders = renamed.length > 0
    ? all.filter(entry => !wantedSet.has(entry) && entry.from && !isInHistory(entry.file)
      && holdsStill(entry.from.was, entry.from.file, safely(() => standsAt(entry.from.file)))
      && !safely(() => standsAt(entry.file)))
    : [];
  const visible = results.filter(entry => !isInHistory(entry.path));
  const kept = new Set(withoutFolders(visible, entry => entry.path, entry => entry.isFolder));
  const keptPaths = new Set([...kept].map(entry => entry.path));
  const alsoBack = visible.filter(entry => !kept.has(entry) && entry.outcome === 'back');
  const bystanderFiles = bystanders.flatMap(entry => [entry.file, entry.from.file]);
  const bystanderCalls = bystanders.flatMap(entry => [...entry.chain, ...entry.from.chain].map(row => row.call));
  const allEdges = [...selectionEdges, ...forwardPairs];
  const backPaths = [...results.filter(entry => entry.outcome === 'back').map(entry => entry.path), ...bystanderFiles];
  const { forward, backward } = graphOf(allEdges);
  const fromBack = reach(backPaths, forward), toBack = reach(backPaths, backward);
  const between = allEdges.filter(({ fromFile, file }) => fromBack.has(fromFile) && toBack.has(file));
  const stepFiles = [...new Set([...bystanderFiles, ...between.flatMap(({ fromFile, file }) => [fromFile, file])])]
    .filter(file => !keptPaths.has(file) && !isInHistory(file));
  return {
    call: id,
    results: [...kept].map(({ isFolder: _isFolder, ...entry }) => entry),
    alsoBack: {
      files: [...new Set([...alsoBack.map(({ path: file }) => file), ...stepFiles])],
      calls: [...new Set([...alsoBack.flatMap(({ calls }) => calls), ...bystanderCalls, ...between.flatMap(({ calls }) => calls)])],
    },
  };
}

function rememberRestored(file, was, restoredFiles, wantedFolders) {
  if (was.kind === 'folder') wantedFolders.add(file);
  else restoredFiles.push(file);
  for (let dir = path.dirname(file); dir !== path.dirname(dir) && !wantedFolders.has(dir); dir = path.dirname(dir)) wantedFolders.add(dir);
}

async function noteFolderMove(call, from, to, restoredFiles, wantedFolders) {
  const has = one => sql('SELECT 1 FROM change WHERE call=? AND path=?').get(call, one);
  const isHandled = one => restoredFiles.some(file => sameOnDisk(file, one))
    || [...wantedFolders].some(folder => sameOnDisk(folder, one));
  const children = isFolder(from) ? [...below(from)].filter(one => !has(one) && !isHandled(one)) : [];
  const named = [
    ...(!has(from) ? [{ file: from, how: 'changed' }] : []),
    ...children.map(file => ({ file, how: isFolder(file) ? 'changed' : 'moved' })),
    ...(!has(to) ? [{ file: to, how: 'changed' }] : []),
  ];
  if (named.length > 0) await keepAll(asBefore(call, named));
}

/** Nothing goes and nothing is replaced before it is kept: this fails instead. */
async function keepBefore(call, file) {
  const [cannot] = await keepAll(asBefore(call, [{ file, how: 'replaced' }]));
  if (cannot) throw cannot.error;
}

async function bringFileBack(call, entry, { ownFolders, going, restoredFiles, wantedFolders }) {
  const { file, to, standing } = entry, { was } = standing;
  const live = safely(() => standsAt(file));
  if (holdsStill(was, file, live)) {
    if (was) rememberRestored(file, was, restoredFiles, wantedFolders);
    return { outcome: 'back' };
  }
  let { other } = standing;
  if (was && !other && !standing.now) {
    const onDisk = safely(() => standsAtNow(file));
    if (onDisk && !going.some(one => sameOnDisk(one.file, file))) other = { ...onDisk, isHere: true };
  }
  if (other && was && !other.isHere) {
    await keepBefore(call, file);
    await put(file, other, undefined, ownFolders);
  }
  if (other && (!was || was.kind === 'folder' || isAsKept(was, other))) return { outcome: 'stays' };
  if (!was) {
    if (!live) return { outcome: 'back' };
    if ((live.kind === 'folder' ? [...wantedFolders] : restoredFiles).some(wanted => sameOnDisk(wanted, file))) return { outcome: 'back' };
    await keepBefore(call, file);
    let stayed = false;
    await withWritableAbove(file, ownFolders, async () => {
      if (live.kind !== 'folder') {
        const before = process.platform === 'win32' ? makeWritable(file) : undefined;
        try { await patiently(() => fs.rmSync(file, { force: true })); forgetNames(); } catch (error) {
          if (before !== undefined) safely(() => fs.chmodSync(file, before));
          throw error;
        }
      } else {
        stopWatchingBelow(file);
        const before = process.platform === 'win32' ? makeWritable(file) : undefined;
        try { fs.rmdirSync(file); forgetNames(); } catch (error) {
          if (before !== undefined) safely(() => fs.chmodSync(file, before));
          if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
          stayed = true;
        }
      }
    });
    return { outcome: stayed ? 'stays' : 'back' };
  }
  const place = other ? nameBeside(file, was) : file;
  const elsewhere = to && holdsStill(was, to.file, to.standing?.now) && safely(() => standsAt(to.file)) ? to.file : undefined;
  if (!elsewhere) for (const colliding of going) if (colliding.file !== place && sameOnDisk(colliding.file, place)) await keepBefore(call, colliding.file);
  await keepBefore(call, place);
  if (!(elsewhere && await moveBack(call, elsewhere, place, ownFolders)) && !await put(place, was, elsewhere, ownFolders)) return { outcome: 'notKept' };
  if (!other) rememberRestored(place, was, restoredFiles, wantedFolders);
  return other ? { outcome: 'beside', beside: place } : { outcome: 'back' };
}

/** A file that was only moved gets its earlier name again. False when that lies on another disk. */
async function moveBack(call, from, file, ownFolders) {
  await keepAll(asBefore(call, [{ file: from, how: 'moved' }]));
  return withWritableAbove(from, ownFolders, () => withWritableAbove(file, ownFolders, async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    forgetNames();
    const before = process.platform === 'win32' ? makeWritable(file) : undefined;
    try { await renamePath(from, file); return true; } catch (error) {
      if (before !== undefined) safely(() => fs.chmodSync(file, before));
      if (error.code !== 'EXDEV') throw error;
      return false;
    }
  }));
}

// ---------------------------------------------------------------- what cannot come back

/** Of the files that are about to be deleted, the ones that could not be brought back. What can is kept from now on. */
async function wouldBeGone({ files }) {
  let count = 0;
  const all = function* () {
    for (const named of files) {
      if (REMADE.has(path.basename(named))) continue;
      const unreadable = [];
      const going = function* () { yield named; if (isFolder(named)) yield* below(named, REMADE, (file, error) => unreadable.push({ file, error })); };
      for (const file of going()) {
        try {
          const now = standsAt(file);
          if (now?.kind !== 'file') { yield { file }; continue; }
          count++;
          yield { file, id: rememberBefore(file, now), isGoing: true };
        } catch (error) {
          if (error.errcode !== undefined) throw error;
          count++;
          yield { file, error };
        }
      }
      count += unreadable.length;
      yield* unreadable;
    }
  };
  const lost = await keepAll(all());
  if (lost.length === 0) return undefined;
  const isWhole = files.length === 1 && lost.length === count && isFolder(files[0]);
  return { count: lost.length, path: isWhole ? files[0] : lost[0].file, isWhole };
}

// ---------------------------------------------------------------- the whole store

function status() {
  const { count, oldest } = sql('SELECT count(*) AS count, min(used) AS oldest FROM content WHERE spare=0').get();
  const onDisk = fs.statSync(DATABASE).size + sql('SELECT coalesce(sum(size), 0) AS size FROM content WHERE hash IS NULL').get().size;
  return { count, size: onDisk, most: room.most, isFull: !canFit(1), ...(oldest ? { oldest } : {}) };
}

/** Clears away what is too old or too much, and what nothing points to any more. */
async function clean() {
  for (const folder of leftovers()) {
    let size = 0;
    await inSlices(below(folder), file => { size += safely(() => fs.lstatSync(file))?.size ?? 0; });
    if (total + size > room.most || freeNow() < room.keepFree) fs.rmSync(folder, { recursive: true, force: true });
  }
  if (room.oldest !== undefined) await inSlices(sql('SELECT id, hash, size, spare FROM content WHERE used<?').all(room.oldest), forget);
  together(() => {
    forgetOldest(tooMuchWith(0));
    sql('DELETE FROM state WHERE id NOT IN (SELECT state FROM seen) AND id NOT IN (SELECT was FROM change WHERE was IS NOT NULL) AND id NOT IN (SELECT now FROM change WHERE now IS NOT NULL)').run();
    // Kept for a deletion that never came.
    sql('UPDATE content SET spare=1 WHERE spare=0 AND id NOT IN (SELECT state.content FROM change JOIN state ON state.id=change.was WHERE state.content IS NOT NULL)').run();
    countContents();
  });
  await inSlices(sql('SELECT id, hash, size, spare FROM content WHERE id NOT IN (SELECT content FROM state WHERE content IS NOT NULL)').all(), forget);
  const kept = new Set(sql('SELECT id FROM content WHERE hash IS NULL').all().map(({ id }) => String(id)));
  for (const name of fs.readdirSync(CONTENTS)) {
    const file = path.join(CONTENTS, name);
    if (!kept.has(name) && isLeft(file)) fs.rmSync(file, { force: true });
  }
  await giveBack();
  setReserve();
}

/** Somebody may be copying it here right now. */
const isLeft = file => Date.now() - (safely(() => fs.statSync(file))?.ctimeMs ?? 0) > HOUR_MS;

/** Nobody can go back in a chat that is deleted. What is in no other one then goes with the next clearing away. */
function forgetChat({ chat }) {
  together(() => {
    sql('DELETE FROM change WHERE call IN (SELECT id FROM call WHERE chat=?)').run(chat);
    sql('DELETE FROM call WHERE chat=?').run(chat);
  });
}

/** What the calls changed stays known, only how it was before is gone. */
async function forgetAll(question) {
  const { size } = question.before ??= status();
  dropLeftovers();
  for (const name of fs.readdirSync(CONTENTS)) fs.rmSync(path.join(CONTENTS, name), { force: true });
  together(() => {
    sql('UPDATE state SET content=NULL WHERE content IS NOT NULL').run();
    sql('DELETE FROM content').run();
    countContents();
  });
  refreshed.clear();
  for (const root of [...watched.keys()]) stopWatching(root);
  await giveBack();
  return { size };
}

// ---------------------------------------------------------------- questions

const questions = {
  begin, end, list: ({ selection }) => list(selection), steps, texts, isAtWork, bringBack, wouldBeGone, status, clean, forgetChat, forgetAll, cutOff, adopt,
  /** Looks at a folder a chat works in before it is needed. */
  prepare: async ({ folders }) => { for (const root of folders) await lookAnew(root); },
};

const canBeHelped = error => isDamaged(error) || isFull(error);
async function help(error) {
  if (isFull(error)) return freeFullDisk();
  trouble(error);
  letGo();
  setAside();
}

/** A question is tried again once its trouble with the disk or the store is out of the way. */
async function answer({ type, number, ...question }) {
  for (;;) {
    try {
      cutOffEnded ??= endCutOff().catch(trouble);
      if (type !== 'begin' && type !== 'end') await cutOffEnded;
      parentPort.postMessage({ type: 'answer', number, answer: await questions[type](question) });
      return;
    } catch (error) {
      try {
        if (question.isLast || !canBeHelped(error)) throw error;
        await help(error);
        question.isLast = true;
      } catch (problem) {
        parentPort.postMessage({ type: 'answer', number, error: problem.message });
        return;
      }
    }
  }
}

parentPort.on('message', message => {
  if (message.type === 'room') room = message;
  else if (message.type === 'there') parentPort.postMessage({ type: 'here' });
  else {
    forgetNames();
    void answer(message);
  }
});
parentPort.postMessage({ type: 'opened' });
`;
