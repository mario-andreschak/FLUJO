/**
 * The worker thread that searches the chats. It keeps a copy of everything that was said in a
 * SQLite file with an index over every three letters in a row, and over every one and two signs of
 * Chinese, Japanese and Korean. When there is no such index, it reads the chats instead.
 * What it does and why: docs/architecture/conversation-search.md.
 *
 * It is plain CommonJS kept as text, because a worker needs a script file or source at run time and
 * the app bundle has no stable path for a `.js` file.
 *
 * Messages (types in conversationSearchWorker.ts):
 *   server -> worker  { type: 'chats', ids, keepFree }  all chats that can be searched, the newest first
 *   server -> worker  { type: 'changed', ids }   these were saved, deleted or brought back
 *   server -> worker  { type: 'findChats' | 'findPlaces', number, ... }, { type: 'cancel', number }
 *   worker -> server  { type: 'opened' }          the index is open and wants to know all chats
 *   worker -> server  { type: 'answer', number, answer?, error? }, { type: 'trouble', text }
 */
import { OWN_LINES } from '@/utils/shared/ownLines';

export const CONVERSATION_SEARCH_WORKER_SOURCE = String.raw`'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setImmediate: nextTurn, setTimeout: sleep } = require('node:timers/promises');
const { getHeapStatistics } = require('node:v8');

const { folders, database } = workerData;
const TRY_AGAIN_MS = 60000;
const DAY_MS = 86400000;
const CATCH_UP_MS = 200;
const ROWS_AT_ONCE = 500;

// ---------------------------------------------------------------- words

/** The same as plainText in src/shared/utils/searchWords.ts. */
function plain(text) {
  return text.replace(/[^\0-\x7f]/g, sign => {
    const base = sign.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return base.length === 1 ? base : sign;
  }).toLowerCase();
}

const holds = (text, words) => { const searched = plain(text); return words.every(word => searched.includes(word)); };

const SIGNS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc]+/gu;
/** A word can have one or two signs in these languages, so each sign and each pair is a word of its own. */
function signsOf(text) {
  const found = new Set();
  for (const [run] of text.matchAll(SIGNS)) {
    const signs = Array.from(run);
    signs.forEach((sign, at) => {
      found.add(sign);
      if (at + 1 < signs.length) found.add(sign + signs[at + 1]);
    });
  }
  return found;
}

/** What the index is asked for. It finds every message with the words, and some more. */
function filterOf(words) {
  const letters = new Set();
  for (const word of words) {
    const signs = Array.from(word);
    for (let at = 0; at + 3 <= signs.length; at++) letters.add(signs.slice(at, at + 3).join(''));
  }
  const parts = letters.size > 0 ? letters : signsOf(words.join(' '));
  if (parts.size === 0) return undefined;
  return {
    table: letters.size > 0 ? 'letters' : 'signs',
    match: [...parts].slice(0, 64).map(part => '"' + part.replaceAll('"', '""') + '"').join(' AND '),
  };
}

const BEFORE = 60;
const LENGTH = 200;
const SENTENCE_END = /[.!?]\s|[\n\u3002\uff01\uff1f]/g;
/** The sentence around the longest of the words, on one line. */
function sentenceOf(text, words) {
  const longest = words.reduce((left, right) => right.length > left.length ? right : left, '');
  const at = Math.max(0, plain(text).indexOf(longest));
  const before = text.slice(Math.max(0, at - BEFORE), at);
  const end = [...before.matchAll(SENTENCE_END)].at(-1);
  const isMiddle = !end && at > BEFORE;
  const from = at - before.length + (end ? end.index + end[0].length : isMiddle ? before.search(/\s\S*$/) + 1 : 0);
  const piece = text.slice(from, from + LENGTH);
  const isCut = from + LENGTH < text.length;
  const space = piece.lastIndexOf(' ');
  const line = (isCut && space > at - from + longest.length ? piece.slice(0, space) : piece)
    .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '').replace(/\s+/g, ' ').trim();
  return (isMiddle ? '\u2026' : '') + line + (isCut ? '\u2026' : '');
}

// ---------------------------------------------------------------- messages

const OWN_LINES = /${OWN_LINES.source}/;
const PAYLOAD = 64 * 1024;
const cut = text => text.length <= PAYLOAD ? text : text.slice(0, PAYLOAD / 2) + '\n' + text.slice(-PAYLOAD / 2);
const listOf = value => Array.isArray(value) ? value : [];
const leavesOf = value => value !== null && typeof value === 'object' ? Object.values(value).flatMap(leavesOf) : [String(value)];

function wordsOfCall(call) {
  let given = String(call?.arguments ?? '');
  try { given = leavesOf(JSON.parse(given)).join(' '); } catch { /* an unfinished call is searched as it is */ }
  return cut((call?.name ?? '') + ' ' + given);
}

function textOf({ role, content, tool_calls: calls }) {
  const said = (typeof content === 'string' ? [content] : listOf(content).flatMap(part => typeof part?.text === 'string' ? [part.text] : []))
    .map(text => text.replace(OWN_LINES, '')).join('\n\n');
  return [role === 'tool' ? cut(said) : said, ...listOf(calls).map(call => wordsOfCall(call?.function))]
    .filter(text => text.trim()).join('\n').normalize('NFC').toWellFormed().replaceAll('\0', ' ');
}

const isFromPerson = message => message.role === 'user' && !message.agentMessage && !message.triggerEvent
  && !message.goalTurn && !message.flujoNotice;

/** What stands in the talk and has words. The steps of helpers stand in the chats of the helpers. */
function entriesOf(messages, start) {
  return messages.flatMap((message, index) => {
    if (typeof message?.role !== 'string' || message.role === 'system' || message.depth > 0) return [];
    const text = textOf(message), at = Math.trunc(message.timestamp);
    return text ? [{
      id: String(message.id ?? start + index), place: start + index, role: message.role,
      own: isFromPerson(message) ? 1 : 0, at: Number.isSafeInteger(at) ? at : 0, text,
    }] : [];
  });
}

const hitOf = ({ id, role, at, text }, words) => ({ messageId: id, role, at, text: sentenceOf(text, words) });

// ---------------------------------------------------------------- the files of a chat

function orNothing(read) {
  try { return read(); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function open(file) {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  if (fs.fstatSync(handle).isFile()) return handle;
  fs.closeSync(handle);
  throw Object.assign(new Error('This is not a file.'), { code: 'ENOENT' });
}

/** A thread that has no memory left takes all of FLUJO with it. What is read at once is in memory several times: as text, as messages and as words. */
function checkFits(bytes) {
  if (bytes > getHeapStatistics().heap_size_limit / 8) throw new Error('This chat is too large to be searched on this machine.');
}

function readText(file) {
  return orNothing(() => {
    const handle = open(file);
    try {
      checkFits(fs.fstatSync(handle).size);
      return fs.readFileSync(handle, 'utf8');
    } finally { fs.closeSync(handle); }
  });
}

/**
 * What a log tells from this position on: messages, and which ones were taken back. A rewrite that a crash cut short
 * is left out. Behind "end" everything has to be read again: a line or a rewrite may not be finished yet.
 */
async function readLog(id, from) {
  const said = new Map(), removed = new Set(), repeated = new Map();
  let rewrite = [], end = from;
  const accept = ({ type, message, messageId, fromChat, depth }) => {
    if (type === 'message:removed' && fromChat) {
      said.delete(messageId);
      removed.add(messageId);
    }
    if (type !== 'message' || !message?.id || message.role === 'system') return;
    let own = message.id;
    if (from === 0 && own.startsWith('stream_codex_item_')) {
      const times = (repeated.get(own) ?? 0) + 1;
      repeated.set(own, times);
      if (times > 1) own += '_legacy_' + times;
    }
    said.set(own, { ...message, id: own, depth });
  };
  const take = line => {
    let event = {};
    if (line.includes('"type":"message') || line.includes('"rewrite":')) {
      try { event = JSON.parse(line); } catch { return; }
    }
    if (rewrite[0]?.rewrite.id !== event.rewrite?.id) rewrite = [];
    if (!event.rewrite) { accept(event); return; }
    rewrite.push(event);
    if (event.rewrite.left > 0) return;
    rewrite.forEach(accept);
    rewrite = [];
  };
  const handle = orNothing(() => open(path.join(folders.logs, id + '.jsonl')));
  if (handle !== undefined) {
    try {
      checkFits(fs.fstatSync(handle).size - from);
      const chunk = Buffer.allocUnsafe(1024 * 1024);
      let begin = [];
      for (let at = from, length; (length = fs.readSync(handle, chunk, 0, chunk.length, at)) > 0; at += length) {
        const bytes = chunk.subarray(0, length);
        let start = 0;
        for (let stop; (stop = bytes.indexOf(10, start)) >= 0; start = stop + 1) {
          take(Buffer.concat([...begin, bytes.subarray(start, stop)]).toString());
          begin = [];
          if (rewrite.length === 0) end = at + stop + 1;
        }
        begin.push(Buffer.from(bytes.subarray(start)));
        await nextTurn();
      }
      take(Buffer.concat(begin).toString());
    } finally { fs.closeSync(handle); }
  }
  return { messages: [...said.values()], removed: [...removed], end };
}

/** The saved messages in their order, and between them what only the log knows. */
function inOneTalk(logged, given) {
  const places = new Map(given.map((message, index) => [message.id, index]));
  const talk = [];
  let next = 0;
  for (const message of logged) {
    const place = places.get(message.id);
    if (place === undefined) talk.push(message);
    else while (next <= place) talk.push(given[next++]);
  }
  return [...talk, ...given.slice(next)];
}

/** How the files of a chat look now. Another mark means that something was said, changed or taken back. */
function markOf(id) {
  const state = orNothing(() => fs.statSync(path.join(folders.states, id + '.json')));
  const logSize = orNothing(() => fs.statSync(path.join(folders.logs, id + '.jsonl')))?.size ?? 0;
  return state && { text: [state.mtimeMs, state.size, logSize].join(' '), state: state.mtimeMs + ' ' + state.size, logSize };
}

function messagesIn(file) {
  const text = readText(file);
  try { return text && listOf(JSON.parse(text)); } catch { return undefined; }
}

/**
 * The files of a saved chat, as parts from the oldest to the newest. A part with other messages has
 * another name. Only a part with a "logSize" grows while it keeps its name: it goes on in the log, and what was read
 * of it says where. What was lost of the message files can still stand in the log.
 */
function filesOf(id) {
  const lost = new Set();
  let mark;
  return {
    mark() {
      const now = markOf(id);
      if (now?.text !== mark?.text) lost.clear();
      mark = now;
      return now?.text;
    },
    lose(name) { lost.add(name); },
    parts() {
      const text = readText(path.join(folders.states, id + '.json'));
      if (text === undefined) return undefined;
      let saved;
      try { saved = JSON.parse(text); } catch { /* the log has the messages of a damaged file too */ }
      const messages = listOf(saved?.messages).map((message, index) => message?.id ? message : { ...message, id: 'message-' + (index + 1) });
      if (!Array.isArray(saved?.messageSegments) || messages.length > 0) {
        return [{
          name: 'all ' + mark.state, start: 0, logSize: mark.logSize,
          async read(from) {
            const log = await readLog(id, from ?? 0);
            return from === undefined ? { ...log, messages: inOneTalk(log.messages, messages) } : log;
          },
        }];
      }
      let start = 0;
      const parts = saved.messageSegments.map(({ file, count }) => {
        const part = {
          name: file, start,
          async read() {
            const messages = messagesIn(path.join(folders.messages, id, file));
            return messages && { messages, removed: [] };
          },
        };
        start += count;
        return part;
      }).filter(({ name }) => !lost.has(name));
      const covered = lost.size > 0 ? 0 : saved.coveredLogPosition?.offset ?? 0;
      if (mark.logSize > covered) {
        parts.push({ name: 'log ' + covered, start, logSize: mark.logSize, read: (from = covered) => readLog(id, from) });
      }
      return parts;
    },
  };
}

/** What was said in a chat, some messages at a time, the newest first. */
async function* readChat(id) {
  const files = filesOf(id), told = new Set();
  for (;;) {
    const parts = files.mark() && files.parts();
    if (!parts) return;
    let isWhole = true;
    for (const part of parts.toReversed()) {
      const piece = await part.read();
      if (!piece) { files.lose(part.name); isWhole = false; break; }
      const entries = entriesOf(piece.messages, part.start).filter(entry => !told.has(entry.id));
      for (const entry of entries) told.add(entry.id);
      for (const messageId of piece.removed) told.add(messageId);
      yield entries.reverse();
      await nextTurn();
    }
    if (isWhole) return;
  }
}

// ---------------------------------------------------------------- the index

const VERSION = 2;
const SCHEMA = [
  'BEGIN IMMEDIATE',
  // A number is never given again: another FLUJO that uses this folder may still know it.
  'CREATE TABLE chat(number INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, mark TEXT)',
  // A part without a name does not have all of its messages. Of one that grows: the place of its next message, and how far its log was read.
  'CREATE TABLE part(number INTEGER PRIMARY KEY, chat INTEGER NOT NULL, name TEXT, start INTEGER NOT NULL, next INTEGER, read INTEGER)',
  'CREATE INDEX part_of_chat ON part(chat)',
  // The key is the time of the message, or the next free one, so the newest are found first without sorting.
  'CREATE TABLE message(key INTEGER PRIMARY KEY, chat INTEGER NOT NULL, part INTEGER NOT NULL, place INTEGER NOT NULL,'
    + ' id TEXT NOT NULL, role TEXT NOT NULL, own INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE(chat, id))',
  'CREATE INDEX message_of_part ON message(part)',
  "CREATE VIRTUAL TABLE letters USING fts5(text, content='', contentless_delete=1, detail=none, tokenize='trigram case_sensitive 1')",
  "CREATE VIRTUAL TABLE signs USING fts5(text, content='', contentless_delete=1, detail=none, tokenize='unicode61 remove_diacritics 0')",
  'PRAGMA user_version=' + VERSION,
  'COMMIT',
].join(';');
const DISK_IS_FULL = 13;
/** No permission, busy, no memory, not writable, not to be opened, something another FLUJO just added: the index itself is fine. */
const NOT_ITS_FAULT = new Set([3, 5, 6, 7, 8, 14, 19]);

let db, sql, openAgainAt = 0, damagedAt = 0;
/** What the disk has to keep for everything else, how much room an index that had to go needs to come back, and how long it waits. */
let keepFree = 0, needed = 0, fullFor = TRY_AGAIN_MS;
/** One for each question that goes through many chats, so that it sees the index as it was when it began. */
const readers = new Set();
/**
 * The chats in the index: id -> { number, mark, isCurrent }. Without a mark the chat was not read to its end yet.
 * Current is one whose files were looked at since the index was opened.
 */
const known = new Map();
/** The next free key behind a time that many messages have. */
const nextKeys = new Map();
const changed = new Set();
/** The chats that were not looked at since the index was opened. Undefined: the server did not name them yet. */
let older;
/** How much of the chats that are being read is in the index. */
const progress = new Map();
/** How long a chat that could not be read has to wait before it is tried again. */
const waits = new Map();

class NoIndex extends Error {}

function removeIndex() {
  for (const end of ['', '-wal', '-shm']) fs.rmSync(database + end, { force: true });
}

const sizeOfIndex = () => ['', '-wal'].reduce((size, end) => size + (fs.statSync(database + end, { throwIfNoEntry: false })?.size ?? 0), 0);

/** How much the disk has above what it has to keep. Where nobody can say it, a full disk is noticed when it is written to. */
function spareRoom() {
  try {
    const { bavail, bsize } = fs.statfsSync(path.dirname(database));
    return bavail * bsize - keepFree;
  } catch { return Infinity; }
}

/** The index is only a copy, so it never takes the room that new messages need: on a short disk it goes. */
function giveRoomBack() {
  if (!db || spareRoom() >= 0) return;
  giveUp(Object.assign(new Error('The disk is nearly full. The chats are searched without an index until there is room again.'), { errcode: DISK_IS_FULL }));
}

/**
 * Without an index the chats are read. A damaged one is made again at once, but only once in a minute. One that had no
 * room comes back when there is twice as much as it had. Where the disk does not say how much that is, it waits longer each time.
 */
function giveUp(error) {
  const code = error.errcode & 0xff, isFull = code === DISK_IS_FULL;
  const isDamaged = error.errcode !== undefined && !isFull && !NOT_ITS_FAULT.has(code);
  for (const connection of [...readers, db]) {
    try { connection?.close(); } catch { /* it is given up anyway */ }
  }
  readers.clear();
  db = undefined;
  known.clear();
  nextKeys.clear();
  older = undefined;
  openAgainAt = Date.now() + (isFull ? fullFor : TRY_AGAIN_MS);
  if (isFull) {
    needed = 2 * sizeOfIndex();
    fullFor = Math.min(DAY_MS, 2 * fullFor);
  }
  if (isDamaged) {
    if (damagedAt + TRY_AGAIN_MS < Date.now()) openAgainAt = 0;
    damagedAt = Date.now();
    setImmediate(openIndex);
  }
  if (isFull || isDamaged) {
    try { removeIndex(); } catch { /* somebody holds the file; it is tried again */ }
  }
  parentPort.postMessage({ type: 'trouble', text: error.message });
}

setInterval(() => {
  if (openIndex()) giveRoomBack();
}, TRY_AGAIN_MS).unref();

function connect() {
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(database, { timeout: 5000 });
  db.exec('PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON; PRAGMA cache_size=-16000');
  return db.prepare('PRAGMA user_version').get().user_version;
}

function openReader() {
  const { DatabaseSync } = require('node:sqlite');
  const reader = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
  readers.add(reader);
  reader.exec('PRAGMA cache_size=-16000');
  return reader;
}

function openIndex() {
  while (!db && Date.now() >= openAgainAt && spareRoom() >= needed) {
    try {
      try { fs.mkdirSync(path.dirname(database), { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      let version = connect();
      if (version !== 0 && version !== VERSION) {
        db.close();
        removeIndex();
        version = connect();
      }
      if (version === 0) db.exec(SCHEMA);
      const prepared = {}, index = db;
      sql = text => prepared[text] ??= index.prepare(text);
      for (const { id, number, mark } of sql('SELECT id, number, mark FROM chat').all()) known.set(id, { number, mark });
      parentPort.postMessage({ type: 'opened' });
    } catch (error) { giveUp(error); }
  }
  return db !== undefined;
}

/** Runs steps in the index as it is now, each as a whole or not at all. None runs in an index that came after it. */
function inThisIndex() {
  const index = db;
  return step => {
    if (db === index) giveRoomBack();
    if (!index || db !== index) throw new NoIndex();
    try {
      db.exec('BEGIN IMMEDIATE');
      const answer = step();
      db.exec('COMMIT');
      return answer;
    } catch (error) {
      if (error.errcode === undefined) { db.exec('ROLLBACK'); throw error; }
      giveUp(error);
      throw new NoIndex();
    }
  };
}

/** Another FLUJO with this folder began to read the same chat. */
class Taken extends Error {}
const TAKEN = 'read by ';

/**
 * The chat belongs to the one that began to read it last, until its mark says what was read. Each step looks whether
 * it is still so: two that read a chat at the same time would take messages away that the other one just added.
 */
function take(id, inIndex) {
  const mine = TAKEN + randomUUID();
  const { number } = inIndex(() => sql('INSERT INTO chat(id, mark) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET mark=excluded.mark RETURNING number').get(id, mine));
  return {
    number,
    inChat: step => inIndex(() => {
      if (sql('SELECT mark FROM chat WHERE number=?').get(number)?.mark !== mine) throw new Taken();
      return step();
    }),
    giveUp: () => inIndex(() => sql('UPDATE chat SET mark=NULL WHERE number=? AND mark=?').run(number, mine)),
  };
}

/** Waits for the other FLUJO that reads this chat, for as long as it goes on to write. */
async function untilRead(id, inIndex, between) {
  for (let writes, last = Date.now(); Date.now() - last < TRY_AGAIN_MS; await sleep(CATCH_UP_MS / 4)) {
    await between();
    const { mark, now } = inIndex(() => ({
      mark: sql('SELECT mark FROM chat WHERE id=?').get(id)?.mark, now: sql('PRAGMA data_version').get().data_version,
    }));
    if (!mark?.startsWith(TAKEN)) return;
    if (now !== writes) last = Date.now();
    writes = now;
  }
}

function removeMessage(key) {
  sql('DELETE FROM letters WHERE rowid=?').run(key);
  sql('DELETE FROM signs WHERE rowid=?').run(key);
  sql('DELETE FROM message WHERE key=?').run(key);
}

const isTaken = key => sql('SELECT 1 FROM message WHERE key=?').get(key) !== undefined;

function freeKeyFor(at) {
  if (!isTaken(at)) return at;
  let key = nextKeys.get(at) ?? at;
  while (isTaken(key)) key++;
  nextKeys.set(at, key + 1);
  return key;
}

function removeMessagesOf(chat, ids) {
  for (const id of ids) {
    const message = sql('SELECT key FROM message WHERE chat=? AND id=?').get(chat, id);
    if (message) removeMessage(message.key);
  }
}

/** Puts messages into the index. One that stands there already in a part that goes away moves to this part. */
function addMessages(chat, part, entries, live) {
  for (const { id, place, role, own, at, text } of entries) {
    const before = sql('SELECT key, part, place, text FROM message WHERE chat=? AND id=?').get(chat, id);
    if (before?.text === text) {
      if (!live.has(before.part)) sql('UPDATE message SET part=?, place=? WHERE key=?').run(part, place, before.key);
      continue;
    }
    if (before) removeMessage(before.key);
    const key = freeKeyFor(at), searched = plain(text), signs = signsOf(searched);
    sql('INSERT INTO message(key, chat, part, place, id, role, own, at, text) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key, chat, part, before?.part === part ? before.place : place, id, role, own, at, text);
    sql('INSERT INTO letters(rowid, text) VALUES(?, ?)').run(key, searched);
    if (signs.size > 0) sql('INSERT INTO signs(rowid, text) VALUES(?, ?)').run(key, [...signs].join(' '));
  }
}

const STEP = 100000;
/** So many messages at once that a search never waits long for its turn. */
function* stepsOf(entries) {
  let step = [], size = 0;
  for (const entry of entries) {
    step.push(entry);
    size += entry.text.length + 500;
    if (size < STEP) continue;
    yield step;
    step = [];
    size = 0;
  }
  if (step.length > 0) yield step;
}

async function removeMessages(inIndex, where, value) {
  for (;;) {
    const rows = inIndex(() => {
      const found = sql('SELECT key FROM message WHERE ' + where + '=? LIMIT ' + ROWS_AT_ONCE).all(value);
      for (const { key } of found) removeMessage(key);
      return found;
    });
    if (rows.length < ROWS_AT_ONCE) return;
    await nextTurn();
  }
}

async function forget({ number, inChat }) {
  inChat(() => sql('DELETE FROM part WHERE chat=?').run(number));
  await removeMessages(inChat, 'chat', number);
  inChat(() => sql('DELETE FROM chat WHERE number=?').run(number));
}

/** Gives some unused pages back to the disk. A tenth of the file may stay unused: the next messages need it. */
function shrink() {
  return db !== undefined && inThisIndex()(() => {
    if (sql('PRAGMA freelist_count').get().freelist_count * 10 <= sql('PRAGMA page_count').get().page_count) return false;
    db.exec('PRAGMA incremental_vacuum(' + ROWS_AT_ONCE + ')');
    return true;
  });
}

/** Brings one chat in the index up to date. What is there already is not read again. */
async function look(id, between) {
  const files = filesOf(id), inIndex = inThisIndex();
  for (;;) {
    const mark = files.mark();
    if (mark && known.get(id)?.mark === mark) {
      known.get(id).isCurrent = true;
      return;
    }
    const there = inIndex(() => sql('SELECT number, mark FROM chat WHERE id=?').get(id));
    if (mark && there?.mark === mark) {
      known.set(id, { ...there, isCurrent: true });
      return;
    }
    const parts = mark && files.parts();
    if (!parts) known.delete(id);
    if (!parts && !there) return;
    const taken = take(id, inIndex);
    try {
      if (!parts) return await forget(taken);
      if (await readInto(id, taken, { files, mark, parts }, between)) return;
    } catch (error) {
      if (error instanceof NoIndex) throw error;
      if (!(error instanceof Taken)) {
        taken.giveUp();
        throw error;
      }
      await untilRead(id, inIndex, between);
    }
  }
}

/** Answers false when a file of the chat was not there any more. */
async function readInto(id, { number: chatNumber, inChat: inIndex }, { files, mark, parts }, between) {
  const { before, same } = inIndex(() => {
    const before = sql('SELECT number, name, start, next, read FROM part WHERE chat=?').all(chatNumber);
    const sizes = new Map(parts.map(({ name, logSize }) => [name, logSize]));
    const same = new Map(before.filter(({ name, read }) => sizes.has(name) && !(read > sizes.get(name))).map(part => [part.name, part]));
    // From here on other parts may take the messages of one that goes away, so it must not count as whole any more.
    for (const part of before) if (same.get(part.name) !== part) sql('UPDATE part SET name=NULL WHERE number=?').run(part.number);
    return { before, same };
  });
  const chat = Object.assign(known.get(id) ?? { mark: null }, { number: chatNumber });
  known.set(id, chat);
  const live = new Set([...same.values()].map(({ number }) => number));
  const told = new Set();
  let done = 0;
  for (const part of parts.toReversed()) {
    const there = same.get(part.name), moved = part.start - (there?.start ?? part.start);
    if (moved !== 0) {
      inIndex(() => {
        sql('UPDATE message SET place=place+? WHERE part=?').run(moved, there.number);
        sql('UPDATE part SET start=?, next=next+? WHERE number=?').run(part.start, moved, there.number);
      });
    }
    if (!there || there.read < part.logSize) {
      const piece = await part.read(there?.read);
      if (!piece) { files.lose(part.name); return false; }
      const next = there ? there.next + moved : part.start;
      const entries = entriesOf(piece.messages, next).filter(entry => !told.has(entry.id));
      for (const entry of entries) told.add(entry.id);
      for (const messageId of piece.removed) told.add(messageId);
      const number = there?.number
        ?? Number(inIndex(() => sql('INSERT INTO part(chat, start) VALUES(?, ?)').run(chat.number, part.start)).lastInsertRowid);
      live.add(number);
      for (let at = 0; at < piece.removed.length; at += ROWS_AT_ONCE) {
        inIndex(() => removeMessagesOf(chat.number, piece.removed.slice(at, at + ROWS_AT_ONCE)));
        await between();
      }
      let added = 0;
      for (const step of stepsOf(entries)) {
        inIndex(() => addMessages(chat.number, number, step, live));
        added += step.length;
        progress.set(id, (done + added / entries.length) / parts.length);
        await between();
      }
      inIndex(() => sql('UPDATE part SET name=?, next=?, read=? WHERE number=?')
        .run(part.name, next + piece.messages.length, piece.end ?? null, number));
    }
    progress.set(id, ++done / parts.length);
  }
  for (const { number } of before) {
    if (live.has(number)) continue;
    await removeMessages(inIndex, 'part', number);
    inIndex(() => sql('DELETE FROM part WHERE number=?').run(number));
  }
  inIndex(() => sql('UPDATE chat SET mark=? WHERE number=?').run(mark, chat.number));
  Object.assign(chat, { mark, isCurrent: true });
  return true;
}

/** A chat that cannot be read now, for example because somebody holds its file, keeps nobody waiting and is tried again. */
async function tryToLook(id, between) {
  try {
    await look(id, between);
    waits.delete(id);
  } catch (error) {
    if (error instanceof NoIndex) throw error;
    if (!waits.has(id)) parentPort.postMessage({ type: 'trouble', text: id + ': ' + error.message });
    waits.set(id, Math.min(TRY_AGAIN_MS, 2 * (waits.get(id) ?? 500)));
    setTimeout(() => { changed.add(id); void work(); }, waits.get(id)).unref();
  } finally { progress.delete(id); }
}

let isWorking = false, isCatchingUp = false;

async function lookAtChanged(except) {
  await nextTurn();
  for (const id of changed) {
    if (id === except) continue;
    changed.delete(id);
    isCatchingUp = true;
    try { await tryToLook(id, nextTurn); } finally { isCatchingUp = false; }
  }
}

/** What changed comes first, then the other chats, the newest first. Searches are answered in between. */
async function work() {
  if (isWorking) return;
  isWorking = true;
  for (;;) {
    try {
      if ((changed.size > 0 || older?.size > 0) && openIndex()) {
        await lookAtChanged();
        const chats = older, [id] = chats ?? [];
        if (id === undefined) continue;
        await tryToLook(id, () => lookAtChanged(id));
        chats.delete(id);
        if (chats.size === 0) fullFor = TRY_AGAIN_MS;
      } else if (shrink()) await nextTurn();
      else break;
    } catch (error) { if (!(error instanceof NoIndex)) throw error; }
  }
  isWorking = false;
}

/** What was said a moment ago is found too, unless it is so much that the person would wait for it. */
async function catchUp() {
  void work();
  for (let waited = 0; (changed.size > 0 || isCatchingUp) && db && waited < CATCH_UP_MS; waited += 10) await sleep(10);
}

/** Whether the index has all it can have of this chat. A chat without files is not known, and there is nothing to read. */
const isRead = id => known.get(id)?.isCurrent || waits.has(id)
  || (!known.has(id) && older !== undefined && !older.has(id) && !changed.has(id));

// ---------------------------------------------------------------- searching

class Cancelled extends Error {}

/**
 * The newest place in each of these chats. chats: the ids of a chat and its helpers, the newest chat first.
 * after: where the hits before these ended, the chat and in the index also its message.
 */
async function findChats({ words, chats, after, limit, isWhole }, isCancelled) {
  await catchUp();
  const ids = chats.flat();
  while (isWhole && db && !ids.every(isRead)) {
    if (isCancelled()) throw new Cancelled();
    await sleep(50);
  }
  if (!openIndex() || (after && after.key === undefined)) return readChatsFor({ words, chats, after, limit }, isCancelled);

  const wanted = new Map();
  chats.forEach((ids, group) => ids.forEach(id => { if (known.has(id)) wanted.set(known.get(id).number, { id, group }); }));
  const read = ids.filter(isRead).length;
  const indexed = read < ids.length ? { indexed: read / ids.length } : {};
  const index = db, filter = filterOf(words), found = new Set(), hits = [];
  let reader;
  try {
    reader = openReader();
    const messageOf = reader.prepare('SELECT id, role, at, text FROM message WHERE key=?');
    const places = filter
      ? reader.prepare('SELECT message.key, message.chat FROM ' + filter.table + ' AS found JOIN message ON message.key=found.rowid WHERE '
        + filter.table + ' MATCH ? ORDER BY found.rowid DESC').iterate(filter.match)
      : reader.prepare('SELECT key, chat FROM message ORDER BY key DESC').iterate();
    for (;;) {
      if (isCancelled()) throw new Cancelled();
      if (db !== index) throw new NoIndex();
      for (let row = 0; row < ROWS_AT_ONCE; row++) {
        const { done, value } = places.next();
        if (done || found.size === chats.length) return { hits, ...indexed };
        const { id, group } = wanted.get(value.chat) ?? {};
        if (id === undefined || found.has(group)) continue;
        const message = messageOf.get(value.key);
        if (!holds(message.text, words)) continue;
        found.add(group);
        if (value.key >= (after?.key ?? Infinity)) continue;
        if (hits.push({ chat: id, ...hitOf(message, words) }) === limit) return { hits, next: { chat: chats[group][0], key: value.key }, ...indexed };
      }
      await nextTurn();
    }
  } catch (error) {
    if (error.errcode === undefined) throw error;
    giveUp(error);
    throw new NoIndex();
  } finally {
    if (readers.delete(reader)) reader.close();
  }
}

/** The same without an index: every chat is read until enough of them have the words. */
async function readChatsFor({ words, chats, after, limit }, isCancelled) {
  const hits = [];
  for (const ids of chats.slice(chats.findIndex(([id]) => id === after?.chat) + 1)) {
    let newest;
    for (const id of ids) {
      try {
        for await (const entries of readChat(id)) {
          if (isCancelled()) throw new Cancelled();
          const message = entries.find(({ text }) => holds(text, words));
          if (!message) continue;
          if (!newest || newest.at < message.at) newest = { chat: id, ...hitOf(message, words) };
          break;
        }
      } catch (error) {
        if (error instanceof Cancelled) throw error;
        parentPort.postMessage({ type: 'trouble', text: id + ': ' + error.message });
      }
    }
    if (newest && hits.push(newest) === limit) return { hits, next: { chat: ids[0] } };
  }
  return { hits };
}

/** All places in one chat, the newest first, as the finished answer. Without words: what the person said. */
async function findPlaces({ words, chat: id }, isCancelled) {
  const hits = [];
  const answer = more => new Uint8Array(Buffer.from('{"hits":[' + hits.join(',') + ']' + more + '}'));
  const add = message => { if (words.length === 0 ? message.own : holds(message.text, words)) hits.push(JSON.stringify(hitOf(message, words))); };
  changed.add(id);
  await catchUp();
  if (!openIndex()) {
    for await (const entries of readChat(id)) {
      if (isCancelled()) throw new Cancelled();
      entries.forEach(add);
    }
    return answer('');
  }
  const chat = known.get(id), filter = filterOf(words), inIndex = inThisIndex();
  const indexed = progress.get(id) ?? (changed.has(id) && !isRead(id) ? 0 : 1);
  const keys = !chat ? [] : inIndex(() => filter
    ? sql('SELECT message.key FROM ' + filter.table + ' AS found JOIN message ON message.key=found.rowid WHERE '
      + filter.table + ' MATCH ? AND message.chat=? ORDER BY message.place DESC').all(filter.match, chat.number)
    : sql('SELECT key FROM message WHERE chat=? AND own>=? ORDER BY place DESC').all(chat.number, words.length === 0 ? 1 : 0));
  for (let at = 0; at < keys.length; at += ROWS_AT_ONCE) {
    if (isCancelled()) throw new Cancelled();
    inIndex(() => {
      for (const { key } of keys.slice(at, at + ROWS_AT_ONCE)) {
        const message = sql('SELECT id, role, own, at, text FROM message WHERE key=? AND chat=?').get(key, chat.number);
        if (message) add(message);
      }
    });
    await nextTurn();
  }
  return answer(indexed < 1 ? ',"indexed":' + indexed : '');
}

/** The questions that are being answered: number -> whether nobody waits for the answer any more. */
const asked = new Map();

async function answer(question) {
  const { type, number } = question;
  const find = type === 'findChats' ? findChats : findPlaces;
  asked.set(number, false);
  const isCancelled = () => asked.get(number);
  for (;;) {
    try {
      const found = await find(question, isCancelled);
      parentPort.postMessage({ type: 'answer', number, answer: found }, found.buffer ? [found.buffer] : []);
      break;
    } catch (error) {
      if (error instanceof NoIndex) continue;
      if (!(error instanceof Cancelled)) parentPort.postMessage({ type: 'answer', number, error: error.message });
      break;
    }
  }
  asked.delete(number);
}

parentPort.on('message', message => {
  switch (message.type) {
    case 'chats':
      keepFree = message.keepFree;
      older = new Set([...message.ids, ...known.keys()]);
      break;
    case 'changed': for (const id of message.ids) changed.add(id); break;
    case 'cancel': if (asked.has(message.number)) asked.set(message.number, true); return;
    default: void answer(message); return;
  }
  void work();
});
openIndex();
`;
