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
 *   server -> worker  { type: 'chats', ids, inTrash, keepFree }  all chats that can be searched, the newest first
 *   server -> worker  { type: 'changed', ids, inTrash }   these were saved, deleted or brought back
 *                     inTrash: the folder of each of these that is deleted
 *   server -> worker  { type: 'findChats' | 'findPlaces', number, ids, inTrash, ... }, { type: 'cancel', number }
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
const { constants } = require('node:buffer');

const { home, folders, database } = workerData;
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
function entriesOf(said) {
  return [...said.values()].flatMap(({ place, message }) => {
    if (typeof message?.role !== 'string' || message.role === 'system' || message.depth > 0) return [];
    const text = textOf(message), at = Math.trunc(message.timestamp);
    return text ? [{
      id: String(message.id ?? place), place, role: message.role,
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

/** The folders of the deleted chats. The files of a chat move there one after the other, and come back the same way. */
const inTrash = new Map();
/** What is read from a file of the chat, wherever the file lies at this moment, or nothing when it is gone. */
function ofChat(id, read, ...file) {
  const deleted = inTrash.get(id);
  for (const place of deleted ? [deleted, home, deleted] : [home]) {
    const found = orNothing(() => read(path.join(place, ...file)));
    if (found !== undefined) return found;
  }
}

const CHUNK = 1024 * 1024;
/** So much of a chat is in memory at once, or one message where that is larger. */
const PIECE = 4 * CHUNK;

async function* chunksOf(handle, from = 0, to = fs.fstatSync(handle).size) {
  for (let at = from; at < to;) {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, to - at));
    const length = fs.readSync(handle, chunk, 0, chunk.length, at);
    if (length === 0) return;
    yield { at, bytes: chunk.subarray(0, length), share: (at + length - from) / (to - from) };
    at += length;
    await nextTurn();
  }
}

/**
 * Collects the bytes of one message, and answers without a text when it is too large. A thread that has no memory
 * left takes all of FLUJO with it, and a message is in memory several times: as bytes, as text, as JSON and as words.
 */
function collector() {
  const most = Math.min(getHeapStatistics().heap_size_limit / 8, constants.MAX_STRING_LENGTH);
  let pieces = [], size = 0;
  return {
    add(bytes) {
      size += bytes.length;
      if (size > most) pieces = [];
      else pieces.push(bytes);
    },
    take() {
      const taken = { size, text: size > most ? undefined : Buffer.concat(pieces).toString() };
      pieces = [];
      size = 0;
      return taken;
    },
  };
}

/** The lines of a log, those of one chunk at a time. */
async function* linesOf(handle, from, to) {
  const line = collector();
  let begin = from;
  for await (const { at, bytes, share } of chunksOf(handle, from, to)) {
    const lines = [];
    let start = 0;
    for (let stop; (stop = bytes.indexOf(10, start)) >= 0; start = stop + 1) {
      line.add(bytes.subarray(start, stop));
      lines.push({ ...line.take(), begin, end: at + stop + 1 });
      begin = at + stop + 1;
    }
    line.add(bytes.subarray(start));
    yield { lines, share };
  }
  yield { lines: [{ ...line.take(), begin }], share: 1 };
}

const QUOTE = 34, COMMA = 44, COLON = 58, BACKSLASH = 92, LIST = 91, LIST_END = 93, OBJECT = 123, OBJECT_END = 125;

/**
 * The messages in a JSON file, those of one chunk at a time: the file is a list of them, or an object with a list named
 * "messages". Of an object also the values of these other names. Throws a SyntaxError when the file is damaged.
 */
async function* valuesIn(handle, names = []) {
  const value = collector();
  let depth = 0, level = 1, name, isObject = false, isText = false, isEscaped = false, isWanted = true, isWhole = false;
  for await (const { bytes, share } of chunksOf(handle)) {
    const values = [];
    let start = 0;
    const keep = end => {
      if (isWanted && depth >= level) value.add(bytes.subarray(start, end));
      start = end;
    };
    const finish = at => {
      keep(at);
      start = at + 1;
      const taken = value.take();
      if (isWanted && taken.text?.trim() !== '') values.push({ name, ...taken });
      if (level === 1 && isObject) { name = undefined; isWanted = true; }
    };
    for (let at = 0; at < bytes.length; at++) {
      const sign = bytes[at];
      if (isText) {
        if (isEscaped) isEscaped = false;
        else if (sign === BACKSLASH) isEscaped = true;
        else if (sign === QUOTE) isText = false;
      } else if (sign === QUOTE) isText = true;
      else if (sign === LIST || sign === OBJECT) {
        if (depth === 0) {
          isObject = sign === OBJECT;
          start = at + 1;
        } else if (depth === 1 && isObject && name === 'messages' && sign === LIST) {
          level = 2;
          isWanted = true;
          start = at + 1;
        }
        depth++;
      } else if (sign === LIST_END || sign === OBJECT_END) {
        if (depth === level) {
          finish(at);
          if (level === 2) { level = 1; isWanted = false; }
          else isWhole = true;
        }
        depth--;
      } else if (depth === level && sign === COMMA) finish(at);
      else if (depth === 1 && level === 1 && isObject && sign === COLON) {
        keep(at);
        start = at + 1;
        name = JSON.parse(value.take().text ?? '""');
        isWanted = names.includes(name);
      }
    }
    keep(bytes.length);
    yield { values, share };
  }
  if (!isWhole) throw new SyntaxError('This file does not go on to its end.');
}

/** Some messages of a part: "said" has them by id with their places, "removed" the ids of those that were taken back. */
const newPiece = () => ({ said: new Map(), removed: new Set(), size: 0, isCut: false });

/** A part whose file is gone or damaged. */
class Lost extends Error {}

async function* messagesIn(id, file, next) {
  const handle = ofChat(id, open, folders.messages, id, file);
  if (handle === undefined) throw new Lost();
  let piece = newPiece();
  try {
    for await (const { values, share } of valuesIn(handle)) {
      for (const { text, size } of values) {
        if (text === undefined) piece.isCut = true;
        else {
          const message = JSON.parse(text);
          piece.said.set(message?.id ?? next, { place: next, message });
        }
        next++;
        piece.size += size;
        if (piece.size < PIECE) continue;
        yield { ...piece, next, share };
        piece = newPiece();
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw new Lost();
    throw error;
  } finally { fs.closeSync(handle); }
  yield { ...piece, next, share: 1 };
}

/** What a line of a log tells, if it is about messages. Nothing when the line is damaged or too large. */
function eventOf({ text }) {
  if (text === undefined) return undefined;
  if (!text.includes('"type":"message') && !text.includes('"rewrite":')) return {};
  try { return JSON.parse(text); } catch { return undefined; }
}

/**
 * What a log tells from this position on: messages, and which ones were taken back. A rewrite that a crash cut short
 * is left out. Behind "end" everything has to be read again: a line or a rewrite may not be finished yet.
 */
async function* readLog(id, from, next) {
  const repeated = new Map();
  let piece = newPiece(), end = from, rewrite;
  const accept = (line, event = {}) => {
    const { type, message, messageId, fromChat, depth } = event;
    if (line.text === undefined) piece.isCut = true;
    if (type === 'message:removed' && fromChat) {
      piece.said.delete(messageId);
      piece.removed.add(messageId);
    }
    if (type !== 'message' || !message?.id || message.role === 'system') return;
    let own = message.id;
    if (from === 0 && own.startsWith('stream_codex_item_')) {
      const times = (repeated.get(own) ?? 0) + 1;
      repeated.set(own, times);
      if (times > 1) own += '_legacy_' + times;
    }
    piece.said.set(own, { place: piece.said.get(own)?.place ?? next++, message: { ...message, id: own, depth } });
    piece.size += line.size;
  };
  const taken = share => {
    const full = { ...piece, next, end, share };
    piece = newPiece();
    return full;
  };
  const handle = ofChat(id, open, folders.logs, id + '.jsonl');
  if (handle !== undefined) {
    try {
      for await (const { lines, share } of linesOf(handle, from)) {
        for (const line of lines) {
          const event = eventOf(line);
          if (event && rewrite?.id !== event.rewrite?.id) rewrite = undefined;
          if (event?.rewrite) {
            rewrite ??= { id: event.rewrite.id, begin: line.begin };
            if (event.rewrite.left > 0) continue;
            for await (const again of linesOf(handle, rewrite.begin, line.end)) {
              for (const accepted of again.lines) {
                accept(accepted, eventOf(accepted));
                if (piece.size >= PIECE) yield taken(share);
              }
            }
            rewrite = undefined;
          } else accept(line, event);
          if (!rewrite) end = line.end ?? end;
          if (piece.size >= PIECE) yield taken(share);
        }
      }
    } finally { fs.closeSync(handle); }
  }
  yield taken(1);
}

/** The messages of a chat that lies in one file, and between them what only the log knows. */
async function* readInOneFile(id) {
  const places = new Map();
  let next = 0, piece = newPiece();
  const handle = ofChat(id, open, folders.states, id + '.json');
  if (handle !== undefined) {
    try {
      for await (const { values, share } of valuesIn(handle)) {
        for (const { name, text, size } of values) {
          if (name !== 'messages') continue;
          const place = next++;
          if (text === undefined) piece.isCut = true;
          else {
            const saved = JSON.parse(text);
            const message = saved?.id ? saved : { ...saved, id: 'message-' + next };
            places.set(message.id, place);
            piece.said.set(message.id, { place, message });
          }
          piece.size += size;
          if (piece.size < PIECE) continue;
          yield { ...piece, next, share: share / 2 };
          piece = newPiece();
        }
      }
    } catch (error) {
      // The log has the messages of a damaged file too.
      if (!(error instanceof SyntaxError)) throw error;
    } finally { fs.closeSync(handle); }
  }
  yield { ...piece, next, share: 1 / 2 };
  let before = -1, between = 1;
  for await (const logged of readLog(id, 0, 0)) {
    const said = new Map();
    for (const [messageId, { message, place }] of logged.said) {
      const saved = places.get(messageId);
      if (saved !== undefined) {
        if (saved > before) { before = saved; between = 1; }
      } else said.set(messageId, { message, place: next === 0 ? place : before + 1 - 1 / ++between });
    }
    const removed = new Set([...logged.removed].filter(messageId => !places.has(messageId)));
    yield { ...logged, said, removed, next: next === 0 ? logged.next : next, share: (1 + logged.share) / 2 };
  }
}

/** How the files of a chat look now. Another mark means that something was said, changed or taken back. */
function markOf(id) {
  const state = ofChat(id, fs.statSync, folders.states, id + '.json');
  const logSize = ofChat(id, fs.statSync, folders.logs, id + '.jsonl')?.size ?? 0;
  return state && { text: [state.mtimeMs, state.size, logSize].join(' '), state: state.mtimeMs + ' ' + state.size, logSize };
}

/** Which files a chat has its messages in, or nothing when all of them stand in the file of the chat. */
async function segmentsOf(handle) {
  const told = {};
  try {
    for await (const { values } of valuesIn(handle, ['messageSegments', 'coveredLogPosition'])) {
      for (const { name, text } of values) {
        if (name === 'messages') return undefined;
        told[name] = JSON.parse(text);
      }
    }
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  return Array.isArray(told.messageSegments) ? told : undefined;
}

/**
 * The files of a saved chat, as parts from the oldest to the newest. A part with other messages has
 * another name. Only a part with a "logSize" grows while it keeps its name: it goes on in the log, and what was read
 * of it says where. What was lost of the message files can still stand in the log. Each part is read in pieces.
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
    async parts() {
      const handle = ofChat(id, open, folders.states, id + '.json');
      if (handle === undefined) return undefined;
      let segments;
      try { segments = await segmentsOf(handle); } finally { fs.closeSync(handle); }
      if (!segments) {
        return [{
          name: 'all ' + mark.state, start: 0, logSize: mark.logSize,
          read: (from, next) => from === undefined ? readInOneFile(id) : readLog(id, from, next),
        }];
      }
      let start = 0;
      const parts = segments.messageSegments.map(({ file, count }) => {
        const part = { name: file, start, read: (_from, next) => messagesIn(id, file, next) };
        start += count;
        return part;
      }).filter(({ name }) => !lost.has(name));
      const covered = lost.size > 0 ? 0 : segments.coveredLogPosition?.offset ?? 0;
      if (mark.logSize > covered) {
        parts.push({ name: 'log ' + covered, start, logSize: mark.logSize, read: (from = covered, next) => readLog(id, from, next) });
      }
      return parts;
    },
  };
}

/** What "pick" finds in a chat, one part of it at a time, in each the newest first. "onCut": a message was too large to be read. */
async function* readChat(id, pick, onCut = () => undefined) {
  const files = filesOf(id), told = new Set();
  for (;;) {
    const parts = files.mark() && await files.parts();
    if (!parts) return;
    let isWhole = true;
    for (const part of parts.toReversed()) {
      const found = new Map(), own = new Set();
      try {
        for await (const { said, removed, isCut } of part.read(undefined, part.start)) {
          if (isCut) onCut();
          for (const messageId of removed) {
            own.add(messageId);
            found.delete(messageId);
          }
          for (const entry of entriesOf(said)) {
            if (told.has(entry.id)) continue;
            own.add(entry.id);
            const hit = pick(entry);
            if (hit) found.set(entry.id, { place: found.get(entry.id)?.place ?? entry.place, hit });
            else found.delete(entry.id);
          }
        }
      } catch (error) {
        if (!(error instanceof Lost)) throw error;
        files.lose(part.name);
        isWhole = false;
        break;
      }
      for (const messageId of own) told.add(messageId);
      yield [...found.values()].sort((left, right) => right.place - left.place).map(({ hit }) => hit);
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
  // Of one that is cut a message was too large to be read.
  'CREATE TABLE part(number INTEGER PRIMARY KEY, chat INTEGER NOT NULL, name TEXT, start INTEGER NOT NULL, next INTEGER, read INTEGER, cut INTEGER NOT NULL DEFAULT 0)',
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
    const parts = mark && await files.parts();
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
      const number = there?.number
        ?? Number(inIndex(() => sql('INSERT INTO part(chat, start) VALUES(?, ?)').run(chat.number, part.start)).lastInsertRowid);
      live.add(number);
      const own = new Set();
      let last, isCut = false;
      try {
        for await (last of part.read(there?.read, there ? there.next + moved : part.start)) {
          const removed = [...last.removed].filter(messageId => !told.has(messageId));
          const entries = entriesOf(last.said).filter(entry => !told.has(entry.id));
          for (const messageId of last.removed) own.add(messageId);
          for (const entry of entries) own.add(entry.id);
          isCut ||= last.isCut;
          for (let at = 0; at < removed.length; at += ROWS_AT_ONCE) {
            inIndex(() => removeMessagesOf(chat.number, removed.slice(at, at + ROWS_AT_ONCE)));
            await between();
          }
          for (const step of stepsOf(entries)) {
            inIndex(() => addMessages(chat.number, number, step, live));
            await between();
          }
          progress.set(id, (done + last.share) / parts.length);
        }
      } catch (error) {
        if (!(error instanceof Lost)) throw error;
        files.lose(part.name);
        return false;
      }
      for (const messageId of own) told.add(messageId);
      inIndex(() => sql('UPDATE part SET name=?, next=?, read=?, cut=max(cut, ?) WHERE number=?')
        .run(part.name, last.next, last.end ?? null, isCut ? 1 : 0, number));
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
    const unread = new Set(ids.filter(id => waits.has(id)));
    for (const { chat } of reader.prepare('SELECT DISTINCT chat FROM part WHERE cut=1').all()) {
      if (wanted.has(chat)) unread.add(wanted.get(chat).id);
    }
    const more = { ...indexed, ...(unread.size > 0 ? { unread: [...unread] } : {}) };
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
        if (done || found.size === chats.length) return { hits, ...more };
        const { id, group } = wanted.get(value.chat) ?? {};
        if (id === undefined || found.has(group)) continue;
        const message = messageOf.get(value.key);
        if (!holds(message.text, words)) continue;
        found.add(group);
        if (value.key >= (after?.key ?? Infinity)) continue;
        if (hits.push({ chat: id, ...hitOf(message, words) }) === limit) return { hits, next: { chat: chats[group][0], key: value.key }, ...more };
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
  const hits = [], unread = new Set();
  const more = () => unread.size > 0 ? { unread: [...unread] } : {};
  const pick = message => {
    if (isCancelled()) throw new Cancelled();
    return holds(message.text, words) && hitOf(message, words);
  };
  for (const ids of chats.slice(chats.findIndex(([id]) => id === after?.chat) + 1)) {
    let newest;
    for (const id of ids) {
      try {
        for await (const [hit] of readChat(id, pick, () => unread.add(id))) {
          if (!hit) continue;
          if (!newest || newest.at < hit.at) newest = { chat: id, ...hit };
          break;
        }
      } catch (error) {
        if (error instanceof Cancelled) throw error;
        unread.add(id);
        parentPort.postMessage({ type: 'trouble', text: id + ': ' + error.message });
      }
    }
    if (newest && hits.push(newest) === limit) return { hits, next: { chat: ids[0] }, ...more() };
  }
  return { hits, ...more() };
}

/** All places in one chat, the newest first, as the finished answer. Without words: what the person said. */
async function findPlaces({ words, chat: id }, isCancelled) {
  const hits = [];
  const answer = more => new Uint8Array(Buffer.from('{"hits":[' + hits.join(',') + ']' + more + '}'));
  const pick = message => {
    if (isCancelled()) throw new Cancelled();
    return (words.length === 0 ? message.own : holds(message.text, words)) && JSON.stringify(hitOf(message, words));
  };
  changed.add(id);
  await catchUp();
  if (!openIndex()) {
    for await (const found of readChat(id, pick)) for (const hit of found) hits.push(hit);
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
        const hit = message && pick(message);
        if (hit) hits.push(hit);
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

function learnPlaces({ ids, inTrash: deleted }) {
  for (const id of ids) inTrash.delete(id);
  for (const [id, folder] of deleted) inTrash.set(id, folder);
}

parentPort.on('message', message => {
  switch (message.type) {
    case 'chats':
      keepFree = message.keepFree;
      learnPlaces(message);
      older = new Set([...message.ids, ...known.keys()]);
      break;
    case 'changed':
      learnPlaces(message);
      for (const id of message.ids) changed.add(id);
      break;
    case 'cancel': if (asked.has(message.number)) asked.set(message.number, true); return;
    default:
      learnPlaces(message);
      void answer(message);
      return;
  }
  void work();
});
openIndex();
`;
