/**
 * The worker thread that keeps how files were before a call of a tool changed them, and brings them back.
 * It needs no git and works in every folder. What it does and why: docs/architecture/earlier-files.md.
 *
 * It is plain CommonJS kept as text, because a worker needs a script file or source at run time and
 * the app bundle has no stable path for a `.js` file.
 *
 * Messages (types in earlierFilesWorker.ts):
 *   server -> worker  { type: 'room', most, oldest?, keepFree, own }   how much may be kept, since when, and FLUJO's own folders
 *   server -> worker  { type: <name of a question>, number, ... }
 *   worker -> server  { type: 'opened' }          asks for the room
 *   worker -> server  { type: 'answer', number, answer?, error? }, { type: 'trouble', text }
 */
export const EARLIER_FILES_WORKER_SOURCE = String.raw`'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn, setTimeout: sleep } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');

const { folder: STORE } = workerData;
const DATABASE = path.join(STORE, 'files.sqlite');
const CONTENTS = path.join(STORE, 'contents');
/** Larger files lie beside the database. */
const IN_DATABASE = 256 * 1024;
/** Other questions are answered in between. */
const SLICE_MS = 15;
/** The clock of a disk runs in steps. */
const CLOCK_MS = 50;
const HOUR_MS = 3600000;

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
  'CREATE INDEX IF NOT EXISTS content_used ON content(used)',
  'CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, size INTEGER NOT NULL, changed REAL NOT NULL, mode INTEGER NOT NULL, target TEXT, content INTEGER)',
  'CREATE INDEX IF NOT EXISTS state_content ON state(content) WHERE content IS NOT NULL',
  'CREATE TABLE IF NOT EXISTS folder(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, looked INTEGER)',
  'CREATE TABLE IF NOT EXISTS seen(folder INTEGER NOT NULL, name TEXT NOT NULL, state INTEGER NOT NULL, PRIMARY KEY(folder, name)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS seen_state ON seen(state)',
  'CREATE TABLE IF NOT EXISTS call(id INTEGER PRIMARY KEY, chat TEXT, conversation TEXT, tool_call TEXT, node TEXT, app TEXT, tool TEXT, machine TEXT, folders TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER, elsewhere INTEGER NOT NULL, back INTEGER NOT NULL, cut_off INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS call_chat ON call(chat, began)',
  'CREATE INDEX IF NOT EXISTS call_conversation ON call(conversation, began)',
  'CREATE INDEX IF NOT EXISTS call_open ON call(id) WHERE ended IS NULL',
  'CREATE TABLE IF NOT EXISTS change(id INTEGER PRIMARY KEY, call INTEGER NOT NULL, path TEXT NOT NULL, was INTEGER, now INTEGER, named INTEGER NOT NULL, unsure INTEGER NOT NULL, UNIQUE(call, path))',
  'CREATE INDEX IF NOT EXISTS change_was ON change(was) WHERE was IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS change_now ON change(now) WHERE now IS NOT NULL',
];

let db, statements = new Map(), total = 0, spareTotal = 0;
let room = { most: Infinity, oldest: undefined, keepFree: 0, own: [] };

function openDatabase() {
  fs.mkdirSync(CONTENTS, { recursive: true });
  // It can hold what nobody else on this computer may read.
  fs.chmodSync(STORE, 0o700);
  const opened = new DatabaseSync(DATABASE);
  try {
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
  const sizes = db.prepare('SELECT spare, sum(size) AS size FROM content GROUP BY spare').all();
  total = sizes.reduce((sum, row) => sum + row.size, 0);
  spareTotal = sizes.find(row => row.spare)?.size ?? 0;
  return db;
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
    try { db.exec('ROLLBACK'); } catch { /* SQLite has already done it */ }
    throw error;
  } finally { isTogether = false; }
}

/** Does one thing after the other and lets other questions be answered in between. */
async function inSlices(things, work) {
  const iterator = things[Symbol.iterator]();
  for (let next = iterator.next(); !next.done;) {
    together(() => {
      for (const until = Date.now() + SLICE_MS; !next.done && Date.now() < until; next = iterator.next()) work(next.value);
    });
    await nextTurn();
  }
}

// ---------------------------------------------------------------- how a file is

const isGone = error => error.code === 'ENOENT' || error.code === 'ENOTDIR';
const orNothing = read => { try { return read(); } catch (error) { if (isGone(error)) return undefined; throw error; } };

/** What stands at a path now. Nothing for what is neither a file, a link nor a folder. */
function standsAt(file) {
  const stat = orNothing(() => fs.lstatSync(file));
  if (!stat) return undefined;
  if (stat.isDirectory()) return { kind: 'folder', size: 0, changed: 0, mode: stat.mode };
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(file);
    return { kind: 'link', size: Buffer.byteLength(target), changed: 0, mode: 0, target, touched: stat.ctimeMs, born: stat.birthtimeMs };
  }
  if (!stat.isFile()) return undefined;
  // Such a file lies in the cloud; reading it would fetch it.
  const isElsewhere = stat.blocks === 0 && stat.size > 4096;
  return { kind: 'file', size: stat.size, changed: stat.mtimeMs, mode: stat.mode, touched: stat.ctimeMs, born: stat.birthtimeMs, isElsewhere };
}

/** A date that was written to a file comes back a little shorter. */
const isSameTime = (left, right) => Math.abs(left - right) < 0.01;
const isSame = (state, now) => state.kind === now.kind
  && (state.kind === 'folder' || (state.kind === 'link' ? state.target === now.target : state.size === now.size && isSameTime(state.changed, now.changed)));

const stateOf = id => id === null || id === undefined ? undefined : sql('SELECT * FROM state WHERE id=?').get(id);
const newState = ({ kind, size, changed, mode, target }) => Number(
  sql('INSERT INTO state(kind, size, changed, mode, target) VALUES(?,?,?,?,?)').run(kind, size, changed, mode, target ?? null).lastInsertRowid);
/** The file was there, but nobody saw how. */
const unseenState = () => newState({ kind: 'unseen', size: 0, changed: 0, mode: 0 });

const isAsKept = (left, right) => left === right || (left !== undefined && right !== undefined && (left.id === right.id
  || (left.kind === right.kind && (left.kind === 'folder' || (left.kind === 'link' ? left.target === right.target : left.content !== null && left.content === right.content)))));

const contentRow = id => id === null || id === undefined ? undefined : sql('SELECT id, hash, size, spare, linked FROM content WHERE id=?').get(id);
const placeOf = id => path.join(CONTENTS, String(id));

/** Whether what was kept is still what it was: a link to a file somebody went on writing in is not. */
function isKept(state) {
  if (state.kind !== 'file') return state.kind !== 'unseen';
  const content = contentRow(state.content);
  if (!content) return false;
  if (content.hash) return true;
  const file = orNothing(() => fs.statSync(placeOf(content.id)));
  return file !== undefined && (content.linked === 0 || (file.size === state.size && isSameTime(file.mtimeMs, state.changed)));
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

const freeNow = () => { const { bavail, bsize } = fs.statfsSync(STORE); return bavail * bsize; };

function forget({ id, hash, size, spare }) {
  sql('UPDATE state SET content=NULL WHERE content=?').run(id);
  sql('DELETE FROM content WHERE id=?').run(id);
  if (!hash) fs.rmSync(placeOf(id), { force: true });
  total -= size;
  if (spare) spareTotal -= size;
}

/** Forgets the oldest until so many bytes are free, or nothing is left. */
function forgetOldest(bytes) {
  for (let missing = bytes; missing > 0;) {
    const some = sql('SELECT id, hash, size, spare FROM content WHERE size>0 ORDER BY used, id LIMIT 200').all();
    if (some.length === 0) return false;
    for (const content of some) {
      if (missing <= 0) break;
      forget(content);
      missing -= content.size;
    }
  }
  return true;
}

/** What is damaged, and the git repositories FLUJO 3.51 and older kept files in. The oldest first. */
const leftovers = () => fs.readdirSync(STORE).filter(name => /^(damaged-\d+|[0-9a-f]{16})$/.test(name)).map(name => path.join(STORE, name))
  .map(folder => ({ folder, at: safely(() => fs.statSync(folder).mtimeMs) ?? 0 })).sort((left, right) => left.at - right.at).map(({ folder }) => folder);

function dropLeftovers() {
  const folders = leftovers();
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
  return folders.length > 0;
}

/** Whether a file of this size can be kept once the oldest ones are gone. */
const canFit = size => size <= room.most && (tooMuchWith(size) <= 0 || freeNow() + total - size >= room.keepFree);

/** Clears away the oldest until there is room. What is only kept in case takes no more than half of it. */
function makeRoom(size, isSpare) {
  if (isSpare && (spareTotal + size > room.most / 2 || freeNow() - size < room.keepFree)) return false;
  return canFit(size) && forgetOldest(tooMuchWith(size));
}

function tooMuchWith(size) {
  const missing = () => Math.max(total + size - room.most, room.keepFree + size - freeNow());
  return missing() > 0 && dropLeftovers() ? missing() : missing();
}

// ---------------------------------------------------------------- keeping what is in a file

class Moved extends Error {}

/** A state gets its content. isGoing: the file is about to be deleted or moved, so a second name for it is enough. */
function keep(file, id, { isGoing = false, isSpare = false } = {}) {
  const state = stateOf(id);
  if (state.kind !== 'file') return true;
  if (isKept(state)) {
    if (!isSpare) isNeeded(state.content);
    return true;
  }
  const asItWas = () => { const now = standsAt(file); if (!now || !isSame(state, now)) throw new Moved(file); };
  const has = content => { sql('UPDATE state SET content=? WHERE id=?').run(content, id); return true; };
  const add = (hash, data) => {
    const content = Number(sql('INSERT INTO content(hash, size, used, spare, data) VALUES(?,?,?,?,?)').run(hash, state.size, Date.now(), isSpare ? 1 : 0, data).lastInsertRowid);
    total += state.size;
    if (isSpare) spareTotal += state.size;
    return content;
  };
  if (state.size <= IN_DATABASE) {
    const data = fs.readFileSync(file);
    asItWas();
    const hash = hashOf(data);
    const known = sql('SELECT id FROM content WHERE hash=?').get(hash);
    if (known) {
      if (!isSpare) isNeeded(known.id);
      return has(known.id);
    }
    return makeRoom(state.size, isSpare) && has(add(hash, data));
  }
  if (!makeRoom(state.size, isSpare)) return false;
  const content = add(null, null);
  const place = placeOf(content);
  try {
    fs.rmSync(place, { force: true });
    if (isGoing && canLink(file, place)) sql('UPDATE content SET linked=1 WHERE id=?').run(content);
    else fs.copyFileSync(file, place, fs.constants.COPYFILE_FICLONE);
    asItWas();
    return has(content);
  } catch (error) {
    forget({ id: content, hash: null, size: state.size, spare: isSpare });
    throw error;
  }
}

function canLink(file, place) {
  try { fs.linkSync(file, place); return true; } catch { return false; }
}

function isNeeded(content) {
  const row = contentRow(content);
  if (!row) return;
  sql('UPDATE content SET used=?, spare=0 WHERE id=?').run(Date.now(), content);
  if (row.spare) spareTotal -= row.size;
}

/** Keeps it when that is possible. The work goes on either way. */
function tryToKeep(file, id, how) {
  try { return keep(file, id, how); } catch (error) {
    if (error.errcode !== undefined) throw error;
    return false;
  }
}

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

/** Everything below a folder, the folder itself not. */
function* below(folder, leftOut = LEFT_OUT) {
  const waiting = [folder];
  while (waiting.length > 0) {
    const dir = waiting.pop();
    for (const entry of orNothing(() => fs.readdirSync(dir, { withFileTypes: true })) ?? []) {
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

/** One folder without the ones in it. Returns these: isNew says that nobody looked into it before. */
function lookInto({ dir, rules }, differences, number) {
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
      const isNew = !folderRow(file);
      if (isKnown && isNew) differences.push({ file, was: null, now: newState(anyFolder), isKnown });
      folders.push({ dir: file, rules, isNew });
      continue;
    }
    const was = before.get(entry.name);
    before.delete(entry.name);
    const now = safely(() => standsAt(file));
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
  if (fs.existsSync(dir)) return;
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
  return differences;
}

/** Only where the system said that something changed. */
async function lookWhere(root, names) {
  const differences = [], number = lastLook = Math.max(Date.now(), lastLook + 1);
  const places = new Set(names.flatMap(name => { const file = path.join(root, name); return [path.dirname(file), file]; }));
  const waiting = [];
  await inSlices(places, place => {
    const now = safely(() => standsAt(place));
    if (!now) for (const row of sql('SELECT id, path FROM folder WHERE ' + isIn('path')).all(...rangeOf(place))) folderIsGone(row, differences);
    if (now?.kind !== 'folder') return;
    const isNew = !folderRow(place), rules = rulesFor(root, place);
    if (rules) waiting.push({ dir: place, rules, isDeep: isNew && place !== root });
  });
  while (waiting.length > 0) {
    together(() => {
      for (const until = Date.now() + SLICE_MS; waiting.length > 0 && Date.now() < until;) {
        const one = waiting.pop();
        waiting.push(...lookInto(one, differences, number).filter(({ isNew }) => isNew || one.isDeep).map(folder => ({ ...folder, isDeep: true })));
      }
    });
    await nextTurn();
  }
  return differences;
}

// ---------------------------------------------------------------- what the system says

/** Here the system itself says what changed below a folder, so that a large one is looked through once and not before and after each command. */
const SAYS_WHAT_CHANGED = process.platform === 'win32' || process.platform === 'darwin';
const NEWS_COME_AFTER_MS = process.platform === 'win32' ? 20 : 150;
/** A folder that is watched cannot be renamed on Windows, so this ends soon after the work there. */
const WATCHED_FOR_MS = 60000;
/** root -> { names, isWhole, watcher } */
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

/** What changed since the last look. Undefined when only a whole look can tell. */
async function newsOf(root) {
  if (!watched.get(root)?.isWhole) return undefined;
  await sleep(NEWS_COME_AFTER_MS);
  const news = watched.get(root);
  if (!news?.isWhole) return undefined;
  clearTimeout(news.ending);
  const endLater = () => { news.ending = setTimeout(() => isGoingOnIn(root) ? endLater() : stopWatching(root), WATCHED_FOR_MS).unref(); };
  endLater();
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
    + isIn('folder.path') + ' ORDER BY state.size, state.changed DESC').all(...rangeOf(root)).map(({ dir, name, id }) => ({ file: path.join(dir, name), now: id }));
}

/** Keeps files in case a command changes them, as many as there is room for. */
const keepInCase = files => inSlices(files, ({ file, now }) => {
  const state = stateOf(now);
  if (state?.kind !== 'file' || spareTotal + state.size > room.most / 2) return;
  if (!safely(() => standsAt(file))?.isElsewhere) tryToKeep(file, now, { isSpare: true });
});

/** Of each folder one look at a time, and one that waits for it. */
const looks = new Map();

/** A look that begins after now. What it finds belongs to the calls that go on there. */
function lookAnew(root) {
  const at = looks.get(root) ?? { running: undefined, next: undefined };
  looks.set(root, at);
  const run = async () => {
    at.next = undefined;
    const news = await newsOf(root);
    const found = await look(root, news);
    await belongsToCalls(found);
    at.keeping = (at.keeping ?? Promise.resolve()).then(() => keepInCase(news ? found : notKeptIn(root))).catch(trouble);
  };
  const start = () => at.running = run().finally(() => { if (!at.next) at.running = undefined; });
  if (!at.running) return start();
  return at.next ??= at.running.catch(() => undefined).then(start);
}
const isKeeping = root => looks.get(root)?.keeping;

// ---------------------------------------------------------------- calls

/** The calls that go on: id -> { began, over?, folders, hasLooked, aloneSince? } */
const going = new Map();

/** The same file under another name keeps its state, so that nothing has to be kept twice. */
function pairMoves(differences) {
  const gone = new Map(), added = new Map();
  const group = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const difference of differences) {
    const state = stateOf(difference.now ?? difference.was);
    if (state?.kind !== 'file' || state.size === 0) continue;
    const key = state.size + ' ' + Math.round(state.changed);
    if (difference.now === null) group(gone, key, difference);
    else if (difference.was === null) group(added, key, difference);
  }
  for (const [key, news] of added) {
    const olds = gone.get(key) ?? [];
    for (const difference of news) {
      const same = olds.length === 1 && news.length === 1 ? olds[0] : olds.find(old => path.basename(old.file) === path.basename(difference.file));
      if (!same || !holdsStill({ ...stateOf(same.was), changed: -1 }, difference.file, standsAt(difference.file)) && contentRow(stateOf(same.was).content)?.hash) continue;
      olds.splice(olds.indexOf(same), 1);
      difference.now = same.was;
      noteSeen(difference.file, same.was);
    }
  }
}

/** What may be the person's own work never takes the place of what the call certainly did. */
function record(call, { file, was, now, isNamed = false, isUnsure = false }) {
  sql('INSERT INTO change(call, path, was, now, named, unsure) VALUES(?,?,?,?,?,?) ON CONFLICT DO UPDATE SET now=excluded.now WHERE excluded.unsure<=change.unsure').run(call, file, was, now, isNamed ? 1 : 0, isUnsure ? 1 : 0);
  const state = stateOf(was);
  if (state?.content) isNeeded(state.content);
}

/** Whose change it is: of several calls that go on in the folder the last one that had begun by then. */
function callOf({ file, isKnown, now, touched }) {
  const calls = [...going.values()].filter(call => call.folders.some(folder => file.startsWith(startOf(folder))) && (now === null || touched === undefined || (isKnown && call.hasLooked) || touched >= call.began - CLOCK_MS));
  const fitting = calls.filter(call => touched === undefined || (touched >= call.began - CLOCK_MS && touched <= (call.over ?? Infinity) + CLOCK_MS));
  return (fitting.length > 0 ? fitting : calls).at(-1);
}

/** Only a program was left at work then, or FLUJO itself was not there: the person may have done it as well. */
const canBeOfPerson = ({ isCutOff, aloneSince }, { touched }) => isCutOff === true || (aloneSince !== undefined && (touched === undefined || touched >= aloneSince - CLOCK_MS));

async function belongsToCalls(differences) {
  if (going.size === 0) return;
  together(() => pairMoves(differences));
  await inSlices(differences, difference => {
    const call = callOf(difference);
    if (!call) return;
    const isNew = difference.now !== null && !difference.isKnown && difference.born >= call.began - CLOCK_MS;
    const was = difference.isKnown || isNew ? difference.was : unseenState();
    record(call.id, { ...difference, was, isUnsure: canBeOfPerson(call, difference) });
  });
}

/** What a call names is kept before it runs, whatever folder it lies in. Returns what could not be kept. */
async function keepNamed(call, named) {
  const notKept = [];
  const before = (file, isGoing) => {
    const now = standsAt(file);
    const state = now ? rememberNow(file, now) : null;
    record(call, { file, was: state, now: state, isNamed: true });
    if (state !== null && !tryToKeep(file, state, { isGoing })) notKept.push(file);
    return now;
  };
  for (const { file, isGoing } of named) {
    if (REMADE.has(path.basename(file)) && standsAt(file)?.kind === 'folder') {
      sql('UPDATE call SET elsewhere=1 WHERE id=?').run(call);
      continue;
    }
    const now = together(() => {
      const missing = [];
      for (let above = path.dirname(file); above !== path.dirname(above) && !fs.existsSync(above); above = path.dirname(above)) missing.push(above);
      for (const above of missing) record(call, { file: above, was: null, now: null, isNamed: true });
      return before(file, isGoing);
    });
    if (now?.kind === 'folder' && isGoing) await inSlices(below(file, REMADE), child => before(child, isGoing));
  }
  return notKept;
}

/** What became of the files a call named. */
async function compareNamed(call) {
  const rows = sql('SELECT path, was, now FROM change WHERE call=? AND named=1').all(call);
  const differences = [];
  const known = new Set(rows.map(row => row.path));
  const compare = (file, was, last) => {
    const now = standsAt(file);
    if (!now) {
      if (last !== null) noteGone(file);
      return differences.push({ file, was, now: null, isNamed: true });
    }
    const state = stateOf(last);
    if (state && isSame(state, now)) return differences.push({ file, was, now: last, isNamed: true });
    const id = rememberNow(file, now);
    differences.push({ file, was, now: id, isNamed: true });
    if (now.size <= IN_DATABASE) tryToKeep(file, id, { isSpare: true });
  };
  await inSlices(rows, ({ path: file, was, now }) => compare(file, was, now));
  for (const { path: file, was } of rows.filter(row => row.was === null)) {
    if (standsAt(file)?.kind !== 'folder') continue;
    await inSlices(below(file), child => { if (!known.has(child)) { known.add(child); compare(child, null, null); } });
  }
  together(() => pairMoves(differences));
  await inSlices(differences, difference => record(call, difference));
}

/** A file that is as it was is no change. */
const dropUnchanged = call => sql('DELETE FROM change WHERE call=? AND was IS now').run(call);

/** Chats keep the numbers of their calls. One that was given before this store was emptied or damaged never comes again. */
const newNumber = () => Math.max(Date.now(), sql('SELECT coalesce(max(id), 0) + 1 AS next FROM call').get().next);
const beginCall = ({ chat, conversation, toolCall, node, app, tool, machine, folders = [], isElsewhere = false, isBack = false }) => Number(
  sql('INSERT INTO call(id, chat, conversation, tool_call, node, app, tool, machine, folders, began, elsewhere, back) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    newNumber(), chat ?? null, conversation ?? null, toolCall ?? null, node ?? null, app ?? null, tool ?? null, machine ?? null,
    JSON.stringify(folders), Date.now(), isElsewhere ? 1 : 0, isBack ? 1 : 0).lastInsertRowid);

const within = (ms, work) => Promise.race([work, sleep(ms, undefined, { ref: false })]);

/** Before a call: keeps what it names, looks at the folders it can change, and waits for that no longer than the person would notice. */
async function begin({ call, named, folders, wait }) {
  const id = beginCall({ ...call, folders });
  const notKept = await keepNamed(id, named);
  const isNew = folders.some(root => !folderRow(root)?.looked);
  let hasLooked = false;
  const looked = Promise.all(folders.map(async root => { await lookAnew(root); await isKeeping(root); })).then(() => { hasLooked = true; }, trouble);
  await within(wait, looked);
  const began = Date.now();
  // What a command deletes in a folder nobody has seen yet is not noticed.
  sql('UPDATE call SET began=?, elsewhere=max(elsewhere, ?) WHERE id=?').run(began, isNew && !hasLooked ? 1 : 0, id);
  going.set(id, { id, began, folders, hasLooked, isAfter: false, chat: call.chat, conversation: call.conversation, machine: call.machine });
  return { id, notKept };
}

/** How many files a call changed, and a sign that is another one when it changed something since. */
const madeBy = call => sql("SELECT count(*) AS count, count(*) || ' ' || total(now) AS sign FROM change WHERE call=?").get(call);

/** This thread may have been started anew while the call went on. */
function reopened(call) {
  const row = sql('SELECT began, folders FROM call WHERE id=?').get(call);
  if (!row) return undefined;
  going.set(call, { id: call, began: row.began, folders: JSON.parse(row.folders), hasLooked: true, isAfter: false });
  return going.get(call);
}

/**
 * After a call. goesOn: a program it started still runs, so the folders are looked at again when that has ended.
 * isAlone: the work that made the call does not go on.
 */
async function end({ call, goesOn = false, isAlone = false }) {
  const one = going.get(call) ?? reopened(call);
  if (!one) return { count: 0, isNews: false };
  one.over ??= Date.now();
  try {
    if (!one.isAfter) await compareNamed(call);
    await Promise.all(one.folders.map(root => lookAnew(root)));
    dropUnchanged(call);
  } finally {
    one.isAfter = true;
    if (isAlone) one.aloneSince ??= one.over;
    if (!goesOn) {
      going.delete(call);
      sql('UPDATE call SET ended=? WHERE id=?').run(Date.now(), call);
    }
  }
  const { count, sign } = madeBy(call);
  const isNews = sign !== one.told && (count > 0 || one.told !== undefined);
  one.told = sign;
  if (count === 0 && !goesOn) sql('DELETE FROM call WHERE id=? AND elsewhere=0').run(call);
  return { count, isNews };
}

/** The work these calls were made for is over; only programs they started go on. */
async function leftAlone({ calls }) {
  for (const one of calls.map(id => going.get(id)).filter(Boolean)) {
    await Promise.all(one.folders.map(root => lookAnew(root)));
    one.aloneSince ??= Date.now();
  }
}

/** Calls FLUJO was cut off in: what changed there since may also be the person's. */
async function endCutOff() {
  for (const { id, folders, began } of sql('SELECT id, folders, began FROM call WHERE ended IS NULL').all()) {
    if (going.has(id)) continue;
    going.set(id, { id, began, folders: JSON.parse(folders), hasLooked: true, isAfter: false, isCutOff: true });
    sql('UPDATE call SET cut_off=1 WHERE id=?').run(id);
    await end({ call: id }).catch(trouble);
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
    const id = newState({ kind: 'file', size: data.length, changed: at, mode: kept.mode });
    let content = sql('SELECT id FROM content WHERE hash=?').get(hash)?.id;
    if (content === undefined && makeRoom(data.length, false)) {
      content = Number(sql('INSERT INTO content(hash, size, used, spare, data) VALUES(?,?,?,0,?)').run(hash, data.length, at, data).lastInsertRowid);
      total += data.length;
    }
    sql('UPDATE state SET content=? WHERE id=?').run(content ?? null, id);
    return id;
  };
  return together(() => {
    const id = beginCall(call);
    sql('UPDATE call SET began=?, ended=? WHERE id=?').run(at, at, id);
    for (const { path: file, was, now } of files) record(id, { file, was: stateFrom(was), now: stateFrom(now) });
    return id;
  });
}

/** Whether another machine's work still goes on in or around a folder. */
const isOfMachineIn = (folder, one) => one.machine !== undefined && one.folders.some(root => folder === root || folder.startsWith(startOf(root)) || root.startsWith(startOf(folder)));
const isAtWork = ({ folder }) => [...going.values()].some(one => isOfMachineIn(folder, one));

/** A program that a chosen call started may still be at work. */
async function catchUp({ chat, calls, machine, folder }) {
  const late = [...going.values()].filter(one => one.isAfter
    && (calls?.includes(one.id) || (chat !== undefined && (one.chat === chat || one.conversation === chat)) || (machine && isOfMachineIn(folder, one))));
  await Promise.all([...new Set(late.flatMap(one => one.folders))].map(lookAnew));
  return late.length > 0;
}

/** Which calls are asked about: of a chat with its helpers since a time, certain ones, or the work of other machines in a folder. */
function chosen({ chat, since, until, calls, machine, folder, from, apart }) {
  if (calls) return ['call.id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR call.chat=? OR call.conversation=?)', [JSON.stringify(calls), chat ?? null, chat ?? null, chat ?? null]];
  if (machine) return ['call.machine IS NOT NULL AND call.id>=? AND ' + isIn('change.path'), [from ?? 0, ...rangeOf(folder)]];
  if (apart) return ['call.chat IS NULL AND call.machine IS NULL', []];
  return ['(call.chat=? OR call.conversation=?) AND call.began>=? AND call.began<=?', [chat, chat, since ?? 0, until ?? Number.MAX_SAFE_INTEGER]];
}

/** What all chosen calls together made of each file, and what stands there now. */
function filesOf(selection) {
  const [where, values] = chosen(selection);
  const rows = sql('SELECT change.path, change.was, change.now, change.unsure, call.id AS call, call.began, call.back FROM change JOIN call ON call.id=change.call WHERE '
    + where + ' ORDER BY call.began, call.id, change.id').all(...values);
  const chains = new Map();
  for (const row of rows) {
    if (chains.has(row.path)) chains.get(row.path).push(row);
    else chains.set(row.path, [row]);
  }
  const files = [];
  for (const [file, chain] of chains) {
    const was = stateOf(chain[0].was), left = stateOf(chain.at(-1).now);
    if (isAsKept(was, left)) continue;
    const now = safely(() => standsAt(file));
    /** Somebody else's version: how the file is now, or how it was between two of the calls. */
    let other;
    const isChanged = !holdsStill(left, file, now);
    if (isChanged) other = now && { ...now, isHere: true };
    else for (let at = chain.length - 1; at > 0 && !other; at--) {
      const earlier = stateOf(chain[at].was);
      if (earlier && !isAsKept(stateOf(chain[at - 1].now), earlier)) other = earlier;
    }
    files.push({ file, was, left, now, other, isChanged, isUnsure: chain.every(row => row.unsure === 1), chain });
  }
  return files;
}
const safely = read => { try { return read(); } catch { return undefined; } };

function withMoves(files) {
  const gone = new Map(files.filter(({ was, left }) => was?.kind === 'file' && !left).map(entry => [entry.was.id, entry]));
  const isFrom = new Set();
  for (const entry of files) {
    const from = !entry.was && entry.left && gone.get(entry.left.id);
    if (!from) continue;
    entry.from = from;
    isFrom.add(from);
  }
  return files.filter(entry => !isFrom.has(entry));
}

const isInHistory = file => path.dirname(file).split(path.sep).some(step => HISTORY.has(step));

const kindOf = ({ from, was, left }) => from ? 'moved' : !was ? 'new' : !left ? 'deleted' : 'changed';
/** A folder matters only when nothing in it says it already. */
function withoutFolders(entries, fileOf, isFolder) {
  const above = new Set();
  for (const entry of entries) for (let dir = path.dirname(fileOf(entry)); !above.has(dir); dir = path.dirname(dir)) above.add(dir);
  return entries.filter(entry => !isFolder(entry) || !above.has(fileOf(entry)));
}

const canComeBack = ({ was, from }) => from ? true : !was || isKept(was);

async function list(selection) {
  const goesOn = await catchUp(selection);
  const files = withoutFolders(withMoves(filesOf(selection)).filter(({ file }) => !isInHistory(file)), entry => entry.file, ({ was, left }) => (was ?? left).kind === 'folder');
  const [where, values] = chosen(selection);
  const isElsewhere = selection.folder === undefined && sql('SELECT 1 FROM call WHERE elsewhere=1 AND ' + where + ' LIMIT 1').get(...values) !== undefined;
  return {
    isElsewhere, goesOn,
    files: files.map(entry => ({
      path: entry.file, kind: kindOf(entry), ...(entry.from ? { from: entry.from.file } : {}),
      canComeBack: canComeBack(entry), isChangedSince: entry.isChanged, isUnsure: entry.isUnsure,
      isThere: entry.now !== undefined, size: (entry.left ?? entry.was).size, at: entry.chain.at(-1).began,
    })),
  };
}

function textOf(state, file, now) {
  if (!state || state.kind === 'folder') return { size: 0, text: '' };
  if (state.kind === 'link') return { size: state.size, text: state.target };
  const content = contentRow(state.content);
  const from = content?.hash ? undefined : content ? placeOf(content.id) : now && holdsStill(state, file, now) ? file : undefined;
  if (!content && !from) return { size: state.size, isMissing: true };
  if (state.size > 1024 * 1024) return { size: state.size, isLarge: true };
  const data = content?.hash ? Buffer.from(sql('SELECT data FROM content WHERE id=?').get(content.id).data) : fs.readFileSync(from);
  return data.includes(0) ? { size: state.size, isBinary: true } : { size: state.size, text: data.toString('utf8') };
}

/** The text of a file before and after each call, the newest first. */
function steps({ selection, file }) {
  const [entry] = withMoves(filesOf(selection)).filter(({ file: found }) => found === file);
  if (!entry) return [];
  return entry.chain.map(row => {
    const was = stateOf(entry.from && row === entry.chain[0] ? row.now : row.was), left = stateOf(row.now);
    const { node, tool } = sql('SELECT node, tool FROM call WHERE id=?').get(row.call);
    return {
      call: row.call, at: row.began, node, tool, isBack: row.back === 1,
      kind: entry.from && row === entry.chain[0] ? 'moved' : !was ? 'new' : !left ? 'deleted' : 'changed',
      ...(entry.from && row === entry.chain[0] ? { from: entry.from.file } : {}),
      was: textOf(was, file, undefined), now: textOf(left, file, entry.now),
    };
  }).reverse();
}

/** How many lines differ is counted from these. Large files are not worth the wait. */
function texts({ selection, files }) {
  const wanted = new Set(files);
  return withMoves(filesOf(selection)).filter(({ file }) => wanted.has(file)).map(entry => {
    const { file, was, left, now, from } = entry;
    return { path: file, was: textOf(from ? from.was : was, file, undefined), now: textOf(left, file, now) };
  });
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

/** Puts a state somewhere, in one step. False when it is not kept any more. */
async function put(file, state, sameElsewhere) {
  if (state.kind === 'folder') { fs.mkdirSync(file, { recursive: true }); return true; }
  if (state.kind === 'unseen') return false;
  const content = state.kind === 'file' ? contentRow(state.content) : undefined;
  if (state.kind === 'file' && !isKept(state) && !sameElsewhere) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const beside = path.join(path.dirname(file), '.' + randomUUID() + '.flujo');
  try {
    if (state.kind === 'link') {
      const leadsTo = safely(() => fs.statSync(path.resolve(path.dirname(file), state.target)));
      fs.symlinkSync(state.target, beside, leadsTo?.isDirectory() ? 'junction' : 'file');
    } else {
      if (content?.hash) fs.writeFileSync(beside, sql('SELECT data FROM content WHERE id=?').get(content.id).data);
      else await fs.promises.copyFile(isKept(state) ? placeOf(content.id) : sameElsewhere, beside, fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(beside, state.mode & 0o7777);
      fs.utimesSync(beside, state.changed / 1000, state.changed / 1000);
    }
    await patiently(() => fs.renameSync(beside, file));
    return true;
  } finally { fs.rmSync(beside, { force: true }); }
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

/** Files come back first, then what was new goes, and at last the folders that are empty then. */
const orderOf = ({ was, left }) => !was ? left?.kind === 'folder' ? 2 : 1 : 0;

/**
 * Makes files what they were before the chosen calls. What somebody else made of a file since stays, and the earlier
 * state lies beside it. The way back is a change like every other, so it can be taken back too. again: files another
 * program held before belong to the same change.
 */
async function bringBack({ selection, paths, call, again }) {
  await catchUp(selection);
  let wanted = filesOf(selection);
  if (paths) {
    const all = withMoves(wanted);
    const isWanted = file => paths.includes(file) || paths.some(folder => file.startsWith(startOf(folder)));
    wanted = all.filter(({ file }) => isWanted(file)).flatMap(entry => entry.from ? [entry, entry.from] : [entry]);
  } else wanted = wanted.filter(({ isUnsure }) => !isUnsure);
  wanted.sort((left, right) => orderOf(left) - orderOf(right) || (orderOf(left) === 2 ? right.file.length - left.file.length : left.file.length - right.file.length));
  const id = again ?? beginCall({ ...call, isBack: true });
  const results = [];
  const elsewhere = new Map(wanted.filter(({ left, now, isChanged }) => left?.kind === 'file' && now && !isChanged).map(({ left, file }) => [left.id, file]));
  for (const { file, was, left, now, other, chain } of wanted) {
    const result = (outcome, more) => results.push({ path: file, outcome, calls: chain.map(row => row.call), isFolder: (was ?? left).kind === 'folder', ...more });
    if (holdsStill(was, file, now)) { result('back'); continue; }
    try {
      await keepNamed(id, [{ file, isGoing: false }]);
      if (other && was && !other.isHere) await put(file, other);
      if (other) {
        if (!was || was.kind === 'folder' || isAsKept(was, other)) { result('stays'); continue; }
        const beside = nameBeside(file, was);
        await keepNamed(id, [{ file: beside, isGoing: false }]);
        const isBeside = await put(beside, was, elsewhere.get(was.id));
        result(isBeside ? 'beside' : 'notKept', isBeside ? { beside } : {});
      } else if (was) result(await put(file, was, elsewhere.get(was.id)) ? 'back' : 'notKept');
      else if (now.kind === 'folder') {
        try { fs.rmdirSync(file); } catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error; }
        result('back');
      } else {
        await patiently(() => fs.rmSync(file, { force: true }));
        result('back');
      }
    } catch (error) {
      if (error.errcode !== undefined) throw error;
      if (!HELD.has(error.code)) trouble(error);
      result('held');
    }
  }
  await compareNamed(id);
  dropUnchanged(id);
  sql('UPDATE call SET ended=? WHERE id=?').run(Date.now(), id);
  return { call: id, results: withoutFolders(results.filter(entry => !isInHistory(entry.path)), entry => entry.path, entry => entry.isFolder).map(({ isFolder: _isFolder, ...entry }) => entry) };
}

// ---------------------------------------------------------------- what cannot come back

/** Of the files that are about to be deleted, the ones that could not be brought back. */
async function wouldBeGone({ files }) {
  const gone = [];
  const check = file => {
    let now;
    try { now = standsAt(file); } catch { gone.push({ path: file, why: 'unreadable' }); return undefined; }
    if (now?.kind !== 'file') return now;
    const seen = seenState(file);
    if (seen && isSame(seen, now) && isKept(seen)) return now;
    size += now.size;
    if (!canFit(size)) gone.push({ path: file, why: 'large', size: now.size });
    else {
      try { fs.closeSync(fs.openSync(file, 'r')); } catch (error) { if (!isGone(error)) gone.push({ path: file, why: 'unreadable' }); }
    }
    return now;
  };
  let size = 0;
  for (const file of files) {
    if (REMADE.has(path.basename(file))) continue;
    if (check(file)?.kind === 'folder') await inSlices(below(file, REMADE), check);
  }
  return gone;
}

// ---------------------------------------------------------------- the whole store

function status() {
  const { count } = sql('SELECT count(DISTINCT content.id) AS count FROM content WHERE spare=0').get();
  const { oldest } = sql('SELECT min(used) AS oldest FROM content WHERE spare=0').get();
  const onDisk = fs.statSync(DATABASE).size + sql('SELECT coalesce(sum(size), 0) AS size FROM content WHERE hash IS NULL').get().size;
  return { count, size: onDisk, most: room.most, isFull: !canFit(1), ...(oldest ? { oldest } : {}) };
}

/** Clears away what is too old or too much, and what nothing points to any more. */
async function clean() {
  const old = leftovers();
  for (const folder of old) {
    let size = 0;
    await inSlices(below(folder), file => { size += safely(() => fs.lstatSync(file))?.size ?? 0; });
    if (total + size > room.most || freeNow() < room.keepFree) fs.rmSync(folder, { recursive: true, force: true });
  }
  if (room.oldest !== undefined) await inSlices(sql('SELECT id, hash, size, spare FROM content WHERE used<?').all(room.oldest), forget);
  together(() => forgetOldest(tooMuchWith(0)));
  sql('DELETE FROM state WHERE id NOT IN (SELECT state FROM seen) AND id NOT IN (SELECT was FROM change WHERE was IS NOT NULL) AND id NOT IN (SELECT now FROM change WHERE now IS NOT NULL)').run();
  await inSlices(sql('SELECT id, hash, size, spare FROM content WHERE id NOT IN (SELECT content FROM state WHERE content IS NOT NULL)').all(), forget);
  const kept = new Set(sql('SELECT id FROM content WHERE hash IS NULL').all().map(({ id }) => String(id)));
  for (const name of fs.readdirSync(CONTENTS)) if (!kept.has(name)) fs.rmSync(path.join(CONTENTS, name), { force: true });
  db.exec('PRAGMA incremental_vacuum');
}

/** Nobody can go back in a chat that is deleted. What is in no other one then goes with the next clearing away. */
function forgetChat({ chat }) {
  together(() => {
    sql('DELETE FROM change WHERE call IN (SELECT id FROM call WHERE chat=?)').run(chat);
    sql('DELETE FROM call WHERE chat=?').run(chat);
  });
}

function forgetAll() {
  const { size } = status();
  going.clear();
  refreshed.clear();
  for (const root of [...watched.keys()]) stopWatching(root);
  letGo();
  for (const name of [DATABASE, DATABASE + '-wal', DATABASE + '-shm', CONTENTS]) fs.rmSync(name, { recursive: true, force: true });
  dropLeftovers();
  open();
  return { size };
}

// ---------------------------------------------------------------- questions

const questions = {
  begin, end, leftAlone, list: ({ selection }) => list(selection), steps, texts, isAtWork, bringBack, wouldBeGone, status, clean, forgetChat, forgetAll, cutOff, adopt,
  /** Looks at a folder a chat works in before it is needed. */
  prepare: async ({ folders }) => { for (const root of folders) await lookAnew(root); },
};

async function answer({ type, number, ...question }) {
  for (let isAgain = false; ; isAgain = true) {
    try {
      cutOffEnded ??= endCutOff().catch(trouble);
      if (type !== 'begin' && type !== 'end') await cutOffEnded;
      parentPort.postMessage({ type: 'answer', number, answer: await questions[type](question) });
      return;
    } catch (error) {
      if (isDamaged(error) && !isAgain) {
        trouble(error);
        letGo();
        setAside();
        continue;
      }
      parentPort.postMessage({ type: 'answer', number, error: error.message });
      return;
    }
  }
}

parentPort.on('message', message => {
  if (message.type === 'room') room = message;
  else void answer(message);
});
parentPort.postMessage({ type: 'opened' });
`;
