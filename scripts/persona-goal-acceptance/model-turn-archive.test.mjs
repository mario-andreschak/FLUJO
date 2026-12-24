import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { encodeFrame, nameOfPiece } from '../../src/backend/execution/flow/modelTurnFrames.ts';
import { readRuntimeModelTurns } from './model-turn-archive.mjs';

const sdkRequest = JSON.stringify({ tools: [{ name: 'read_file' }] });
const frameOf = (id, timestamp, change = {}, text = sdkRequest) => encodeFrame({
  turns: [{ entry: { id, conversationId: 'conversation', archiveVersion: 3, outcome: 'running', timestamp, ...change },
    fields: { sdkRequest: { depth: 0, pieces: nameOfPiece(sdkRequest) } } }],
  pieces: nameOfPiece(sdkRequest), lengths: [text.length],
}, zstdCompressSync(text));

async function inChat(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-turn-evidence-'));
  try {
    const directory = path.join(root, 'conversation');
    await fs.mkdir(directory);
    await run(directory, bytes => fs.writeFile(path.join(directory, 'turns.log'), bytes));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('collector returns the requests of a chat with their outcomes, bound to the hash of its files', () => inChat(async (directory, write) => {
  const log = Buffer.concat([frameOf('later', 2), frameOf('earlier', 1), encodeFrame({ outcomes: [['later', 'error']] }, Buffer.alloc(0))]);
  await write(log);
  const turns = await readRuntimeModelTurns(directory);
  assert.deepEqual(turns.map(({ turn }) => [turn.id, turn.outcome]), [['earlier', 'running'], ['later', 'error']]);
  assert.deepEqual(turns[0].request, JSON.parse(sdkRequest));
  assert.equal(turns[0].turn.sourceFileSha256, createHash('sha256').update(log).digest('hex'));
}));

test('collector rejects foreign, unsupported, contradictory and damaged requests', () => inChat(async (directory, write) => {
  for (const change of [{ conversationId: 'other' }, { archiveVersion: 2 }, { outcome: 'completed' }]) {
    await write(frameOf('dispatch', 1, change));
    await assert.rejects(readRuntimeModelTurns(directory), /archive identity/);
  }
  await write(frameOf('dispatch', 1, {}, sdkRequest.replace('read', 'sent')));
  await assert.rejects(readRuntimeModelTurns(directory), /damaged/);
}));
