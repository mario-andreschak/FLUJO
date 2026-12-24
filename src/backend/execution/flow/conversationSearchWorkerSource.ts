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
 *   server -> worker  { type: 'chats', ids }     all chats that can be searched, the newest first
 *   server -> worker  { type: 'changed', ids }   these were saved, deleted or brought back
 *   server -> worker  { type: 'findChats' | 'findPlaces', number, ... }, { type: 'cancel', number }, { type: 'close' }
 *   worker -> server  { type: 'opened' }          the index is open and wants to know all chats
 *   worker -> server  { type: 'answer', number, answer?, error? }, { type: 'trouble', text }
 */
export const CONVERSATION_SEARCH_WORKER_SOURCE = String.raw`'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { setImmediate: nextTurn, setTimeout: sleep } = require('node:timers/promises');

const { folders, database } = workerData;
const TRY_AGAIN_MS = 60000;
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
  const said = typeof content === 'string' ? content
    : listOf(content).flatMap(part => typeof part?.text === 'string' ? [part.text] : []).join('\n\n');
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

function readText(file) {
  return orNothing(() => {
    const handle = open(file);
    try { return fs.readFileSync(handle, 'utf8'); } finally { fs.closeSync(handle); }
  });
}

/** The messages a log tells of from this position on. A rewrite that a crash cut short is left out. */
async function messagesInLog(id, from) {
  const said = new Map(), repeated = new Map();
  let rewrite = [];
  const accept = ({ type, message, messageId, fromChat, depth }) => {
    if (type === 'message:removed' && fromChat) said.delete(messageId);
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
    if (!line.includes('"type":"message') && !line.includes('"rewrite":')) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (rewrite[0]?.rewrite.id !== event.rewrite?.id) rewrite = [];
    if (!event.rewrite) { accept(event); return; }
    rewrite.push(event);
    if (event.rewrite.left === 0) rewrite.forEach(accept);
  };
  const handle = orNothing(() => open(path.join(folders.logs, id + '.jsonl')));
  if (handle === undefined) return said;
  try {
    const decoder = new StringDecoder('utf8'), chunk = Buffer.allocUnsafe(1024 * 1024);
    let line = [];
    for (let at = from > fs.fstatSync(handle).size ? 0 : from, length; (length = fs.readSync(handle, chunk, 0, chunk.length, at)) > 0; at += length) {
      const [rest, ...lines] = decoder.write(chunk.subarray(0, length)).split('\n');
      line.push(rest);
      for (const next of lines) { take(line.join('')); line = [next]; }
      await nextTurn();
    }
    take(line.join(''));
  } finally { fs.closeSync(handle); }
  return said;
}

/** The saved messages in their order, and between them what only the log knows. */
function inOneTalk(logged, given) {
  const places = new Map(given.map((message, index) => [message.id, index]));
  const talk = [];
  let next = 0;
  for (const message of logged.values()) {
    const place = places.get(message.id);
    if (place === undefined) talk.push(message);
    else while (next <= place) talk.push(given[next++]);
  }
  return [...talk, ...given.slice(next)];
}

/** How the files of a chat look now. Another mark means that something was said, changed or taken back. */
function markOf(id) {
  const state = orNothing(() => fs.statSync(path.join(folders.states, id + '.json')));
  const log = orNothing(() => fs.statSync(path.join(folders.logs, id + '.jsonl')));
  return state && { text: [state.mtimeMs, state.size, log?.size ?? 0].join(' '), logSize: log?.size ?? 0 };
}

function messagesIn(file) {
  const text = readText(file);
  try { return text && listOf(JSON.parse(text)); } catch { return undefined; }
}

/**
 * The files of a saved chat, as parts from the oldest to the newest. A part with other messages has
 * another name. What was lost of the message files can still stand in the log.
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
        return [{ name: mark.text, start: 0, read: async () => inOneTalk(await messagesInLog(id, 0), messages) }];
      }
      let start = 0;
      const parts = saved.messageSegments.map(({ file, count }) => {
        const part = { name: file, start, read: async () => messagesIn(path.join(folders.messages, id, file)) };
        start += count;
        return part;
      }).filter(({ name }) => !lost.has(name));
      const covered = lost.size > 0 ? 0 : saved.coveredLogPosition?.offset ?? 0;
      if (mark.logSize > covered) {
        parts.push({ name: 'log ' + covered + ' ' + mark.logSize, start, read: async () => [...(await messagesInLog(id, covered)).values()] });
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
      const messages = await part.read();
      if (!messages) { files.lose(part.name); isWhole = false; break; }
      const entries = entriesOf(messages, part.start).filter(entry => !told.has(entry.id));
      for (const entry of entries) told.add(entry.id);
      yield entries.reverse();
      await nextTurn();
    }
    if (isWhole) return;
  }
}

// ---------------------------------------------------------------- the index

const VERSION = 1;
const SCHEMA = [
  'BEGIN IMMEDIATE',
  'CREATE TABLE chat(number INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, mark TEXT)',
  // A part without a name was not read to its end.
  'CREATE TABLE part(number INTEGER PRIMARY KEY, chat INTEGER NOT NULL, name TEXT, start INTEGER NOT NULL)',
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
/** No permission, busy, no memory, not writable, a full disk: the index itself is fine. */
const NOT_ITS_FAULT = new Set([3, 5, 6, 7, 8, 13, 14]);

let db, sql, openAgainAt = 0, damagedAt = 0;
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

/** A damaged index is made again at once, but only once in a minute. Until there is one, the chats are read. */
function giveUp(error) {
  try { db?.close(); } catch { /* it is given up anyway */ }
  db = undefined;
  known.clear();
  nextKeys.clear();
  older = undefined;
  openAgainAt = Date.now() + TRY_AGAIN_MS;
  if (error.errcode !== undefined && !NOT_ITS_FAULT.has(error.errcode & 0xff)) {
    if (damagedAt + TRY_AGAIN_MS < Date.now()) openAgainAt = 0;
    damagedAt = Date.now();
    try { removeIndex(); } catch { /* somebody holds the file; it is tried again */ }
  }
  setTimeout(() => void work(), TRY_AGAIN_MS + 1).unref();
  parentPort.postMessage({ type: 'trouble', text: error.message });
}

function connect() {
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(database, { timeout: 5000 });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON; PRAGMA cache_size=-16000');
  return db.prepare('PRAGMA user_version').get().user_version;
}

function openIndex() {
  while (!db && Date.now() >= openAgainAt) {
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
    if (!index || db !== index) throw new NoIndex();
    try {
      db.exec('BEGIN');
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

/** Puts messages into the index. One that stands there already in a part that goes away moves to this part. */
function addMessages(chat, part, entries, live) {
  for (const { id, place, role, own, at, text } of entries) {
    const before = sql('SELECT key, part, text FROM message WHERE chat=? AND id=?').get(chat, id);
    if (before?.text === text) {
      if (!live.has(before.part)) sql('UPDATE message SET part=?, place=? WHERE key=?').run(part, place, before.key);
      continue;
    }
    if (before) removeMessage(before.key);
    const key = freeKeyFor(at), searched = plain(text), signs = signsOf(searched);
    sql('INSERT INTO message(key, chat, part, place, id, role, own, at, text) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key, chat, part, place, id, role, own, at, text);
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

async function forget(id, inIndex) {
  const chat = known.get(id);
  if (!chat) return;
  known.delete(id);
  inIndex(() => {
    sql('UPDATE chat SET mark=NULL WHERE number=?').run(chat.number);
    sql('DELETE FROM part WHERE chat=?').run(chat.number);
  });
  await removeMessages(inIndex, 'chat', chat.number);
  inIndex(() => sql('DELETE FROM chat WHERE number=?').run(chat.number));
}

/** Brings one chat in the index up to date. Parts that are there already are not read again. */
async function look(id, between) {
  const files = filesOf(id), inIndex = inThisIndex();
  for (;;) {
    const mark = files.mark();
    if (mark && known.get(id)?.mark === mark) {
      known.get(id).isCurrent = true;
      return;
    }
    const parts = mark && files.parts();
    if (!parts) return forget(id, inIndex);
    if (!known.has(id)) {
      const { lastInsertRowid } = inIndex(() => sql('INSERT INTO chat(id) VALUES(?)').run(id));
      known.set(id, { number: Number(lastInsertRowid), mark: null });
    }
    const chat = known.get(id);
    const before = inIndex(() => sql('SELECT number, name, start FROM part WHERE chat=?').all(chat.number));
    const same = new Map(parts.flatMap(({ name }) => before.filter(part => part.name === name)).map(part => [part.name, part]));
    const live = new Set([...same.values()].map(({ number }) => number));
    const told = new Set();
    let done = 0, isWhole = true;
    for (const part of parts.toReversed()) {
      const there = same.get(part.name);
      if (there && there.start !== part.start) {
        inIndex(() => {
          sql('UPDATE message SET place=place+? WHERE part=?').run(part.start - there.start, there.number);
          sql('UPDATE part SET start=? WHERE number=?').run(part.start, there.number);
        });
      } else if (!there) {
        const messages = await part.read();
        if (!messages) { files.lose(part.name); isWhole = false; break; }
        const entries = entriesOf(messages, part.start).filter(entry => !told.has(entry.id));
        for (const entry of entries) told.add(entry.id);
        const number = Number(inIndex(() => sql('INSERT INTO part(chat, start) VALUES(?, ?)').run(chat.number, part.start)).lastInsertRowid);
        live.add(number);
        let added = 0;
        for (const step of stepsOf(entries)) {
          inIndex(() => addMessages(chat.number, number, step, live));
          added += step.length;
          progress.set(id, (done + added / entries.length) / parts.length);
          await between();
        }
        inIndex(() => sql('UPDATE part SET name=? WHERE number=?').run(part.name, number));
      }
      progress.set(id, ++done / parts.length);
    }
    if (!isWhole) continue;
    for (const { number } of before) {
      if (live.has(number)) continue;
      await removeMessages(inIndex, 'part', number);
      inIndex(() => sql('DELETE FROM part WHERE number=?').run(number));
    }
    inIndex(() => sql('UPDATE chat SET mark=? WHERE number=?').run(mark, chat.number));
    Object.assign(chat, { mark, isCurrent: true });
    return;
  }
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
  while ((changed.size > 0 || older?.size > 0) && openIndex()) {
    try {
      await lookAtChanged();
      const chats = older, [id] = chats ?? [];
      if (id === undefined) continue;
      await tryToLook(id, () => lookAtChanged(id));
      chats.delete(id);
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

/** The newest place in each of these chats. chats: the ids of a chat and its helpers, the newest chat first. */
async function findChats({ words, chats, after, limit, isWhole }, isCancelled) {
  const filter = filterOf(words);
  if (!filter) return { hits: [] };
  await catchUp();
  const ids = chats.flat();
  while (isWhole && db && !ids.every(isRead)) {
    if (isCancelled()) throw new Cancelled();
    await sleep(50);
  }
  if (typeof after === 'string' || !openIndex()) return readChatsFor({ words, chats, after, limit }, isCancelled);

  const wanted = new Map();
  chats.forEach((ids, group) => ids.forEach(id => { if (known.has(id)) wanted.set(known.get(id).number, { id, group }); }));
  const read = ids.filter(isRead).length;
  const indexed = read < ids.length ? { indexed: read / ids.length } : {};
  const inIndex = inThisIndex(), found = new Set(), hits = [];
  for (let below = Number.MAX_SAFE_INTEGER; ;) {
    if (isCancelled()) throw new Cancelled();
    const rows = inIndex(() => {
      const rows = sql('SELECT message.key, message.chat FROM ' + filter.table + ' AS found JOIN message ON message.key=found.rowid WHERE '
        + filter.table + ' MATCH ? AND found.rowid<? ORDER BY found.rowid DESC LIMIT ' + ROWS_AT_ONCE).all(filter.match, below);
      for (const { key, chat } of rows) {
        const { id, group } = wanted.get(chat) ?? {};
        if (id === undefined || found.has(group)) continue;
        const message = sql('SELECT id, role, at, text FROM message WHERE key=?').get(key);
        if (!holds(message.text, words)) continue;
        found.add(group);
        if (key >= (after ?? Infinity)) continue;
        if (hits.push({ chat: id, ...hitOf(message, words) }) === limit) return { next: key };
      }
      return rows;
    });
    if (rows.next !== undefined) return { hits, next: rows.next, ...indexed };
    if (rows.length < ROWS_AT_ONCE) return { hits, ...indexed };
    below = rows.at(-1).key;
    await nextTurn();
  }
}

/** The same without an index: every chat is read until enough of them have the words. */
async function readChatsFor({ words, chats, after, limit }, isCancelled) {
  const hits = [];
  for (const ids of chats.slice(chats.findIndex(([id]) => id === after) + 1)) {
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
    if (newest && hits.push(newest) === limit) return { hits, next: ids[0] };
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
    case 'chats': older = new Set([...message.ids, ...known.keys()]); break;
    case 'changed': for (const id of message.ids) changed.add(id); break;
    case 'cancel': if (asked.has(message.number)) asked.set(message.number, true); return;
    case 'close': db?.close(); process.exit(); break;
    default: void answer(message); return;
  }
  void work();
});
openIndex();
`;
