import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { finishedLines, readTraceLines } from './turn-trace-lines.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

test('a trace line FLUJO is still appending is left for the next read, never parsed half-written', () => {
  const written = `${JSON.stringify({ spans: [{ name: 'a' }] })}\n${JSON.stringify({ spans: [{ name: 'b' }] })}\n`;
  const halfWritten = `${written}{"spans":[{"name":"c`;
  assert.throws(() => halfWritten.split('\n').filter(Boolean).map((line) => JSON.parse(line)), /Unterminated string/);
  assert.deepEqual(finishedLines(halfWritten), finishedLines(written));
  assert.deepEqual(finishedLines(halfWritten).map((line) => JSON.parse(line)), [{ spans: [{ name: 'a' }] }, { spans: [{ name: 'b' }] }]);
  assert.deepEqual(finishedLines(`${halfWritten}"}]}\n`).map((line) => JSON.parse(line).spans[0].name), ['a', 'b', 'c']);
  assert.deepEqual(finishedLines('{"a":1}\r\n{"b":2}\r\n{"c'), ['{"a":1}', '{"b":2}']);
  assert.deepEqual(finishedLines('{"spans":['), []);
  assert.deepEqual(finishedLines(''), []);
});

test('the lines of a full trace FLUJO put aside are read too, before those of the file it goes on with', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'flujo-trace-lines-'));
  try {
    const file = path.join(folder, 'trace.jsonl');
    assert.deepEqual(await readTraceLines(file), []);
    writeFileSync(`${file}.1`, '{"a":1}\n');
    writeFileSync(file, '{"b":2}\n{"c');
    assert.deepEqual(await readTraceLines(file), ['{"a":1}', '{"b":2}']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

function scriptFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules') return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return scriptFiles(full);
    return /\.(mjs|cjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

test('every script that reads the turn trace reads only its finished lines', () => {
  const readsTrace = /readFile(?:Sync)?\(\s*(?:traceFile|TRACE_FILE)\b/;
  const readers = scriptFiles(SCRIPTS).filter((file) => readsTrace.test(readFileSync(file, 'utf8')));
  assert.ok(readers.length >= 3, `expected the trace readers, found ${readers.map((file) => path.relative(SCRIPTS, file)).join(', ')}`);
  const unsafe = readers.flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/)
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => readsTrace.test(line) && !line.includes('finishedLines('))
    .map(({ number }) => `${path.relative(SCRIPTS, file)}:${number}`));
  assert.deepEqual(unsafe, [], 'Read the turn trace with finishedLines() from scripts/turn-trace-lines.mjs: FLUJO may still be appending its last line.');
});
