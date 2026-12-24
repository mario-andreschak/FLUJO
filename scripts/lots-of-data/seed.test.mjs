import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimDataDir, fillDataDir } from '../flujo-drive-seed.mjs';
import { instanceEnv } from '../flujo-drive.mjs';

const appCode = createRequire(import.meta.url)('./app-code.cjs');
const REQUEST = { seed: 5, size: 'little', today: '2026-12-23', standIns: 'http://127.0.0.1:4999' };

async function filled(t, seed) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'flujo-seed-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  claimDataDir(dir);
  const seeded = await fillDataDir(dir, { ...REQUEST, seed }, instanceEnv(process.env, { dataDir: dir, port: 0 }, () => {}), () => {});
  return { dir, seeded };
}

/** Everything FLUJO saved, by file. Left out: the list of chats, which remembers when each file was written, and locks. */
function savedIn(dir) {
  const db = path.join(dir, 'workspaces', 'default-workspace', 'db');
  const files = readdirSync(db, { recursive: true }).filter((file) => statSync(path.join(db, file)).isFile() && !/conversation-(index|summaries)|\.runtime-locks/.test(file));
  return Object.fromEntries(files.sort().map((file) => [file.replaceAll('\\', '/'), readFileSync(path.join(db, file), 'utf8').replaceAll(JSON.stringify(dir).slice(1, -1), 'DATA')]));
}

test('a seeded folder holds every state, reads like any other in FLUJO, and comes out the same for the same number', async (t) => {
  const [one, again, other] = await Promise.all([filled(t, 5), filled(t, 5), filled(t, 6)]);
  const saved = savedIn(one.dir);
  const savedAgain = savedIn(again.dir);
  assert.deepEqual(Object.keys(savedAgain), Object.keys(saved));
  const changed = Object.keys(saved).filter((file) => savedAgain[file] !== saved[file]);
  assert.deepEqual(changed, [], changed.length ? `${savedAgain[changed[0]].slice(0, 2000)}\n--- the first time ---\n${saved[changed[0]].slice(0, 2000)}` : undefined);
  assert.notDeepEqual(Object.keys(savedIn(other.dir)), Object.keys(saved));

  process.env.FLUJO_DATA_DIR = one.dir;
  const { openChats, rowMaker } = appCode.load('@/backend/execution/flow/conversationList');
  const { loadConversationMarks } = appCode.load('@/backend/execution/flow/conversationMarks');
  const { chatStateOf, isUnread } = appCode.load('@/shared/types/chatPage');
  const chats = await openChats(true);
  const rows = [...chats.ids()].map(rowMaker(chats, await loadConversationMarks()));
  assert.deepEqual([...new Set(rows.map(chatStateOf))].sort(), ['done', 'failed', 'needs-you', 'paused']);
  assert.deepEqual([...new Set(rows.map(({ waitingFor }) => waitingFor))].sort(), ['approval', 'question', undefined]);
  for (const special of [(row) => row.pinned, (row) => row.archivedAt, isUnread, (row) => row.folder, (row) => row.helpers?.total >= 4, (row) => row.status === 'capped']) {
    assert.ok(rows.some(special), `no chat with ${special}`);
  }
  assert.equal(rows.filter(({ title }) => title === 'Weekly report').length, 2);
  assert.equal(chats.get(one.seeded.chats.longest).title, 'A chat with 200 messages');

  const { ticketService } = appCode.load('@/backend/services/ticket');
  assert.deepEqual([...new Set((await ticketService.listTickets({ limit: 100 })).items.map(({ status }) => status))].sort(), ['done', 'open']);
  const { listMeetings } = appCode.load('@/backend/services/meetings');
  assert.deepEqual([...new Set((await listMeetings()).map(({ status }) => status))].sort(), ['cancelled', 'completed', 'draft', 'error', 'paused']);
});
