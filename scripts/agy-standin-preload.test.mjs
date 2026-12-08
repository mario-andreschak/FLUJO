import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const preload = fileURLToPath(new URL('./agy-standin-preload.cjs', import.meta.url));

/** Starts "agy" for a profile in a process with the preload and returns what answered `authenticate`. */
function startAgy(profileDir, extra = []) {
  const script = `
    const { spawn } = require('node:child_process');
    const child = spawn(${JSON.stringify(path.join(os.tmpdir(), 'no-such-folder', 'agy'))},
      ['acp', '--gemini-dir', ${JSON.stringify(profileDir)}, ...${JSON.stringify(extra)}], { stdio: ['pipe', 'pipe', 'ignore'] });
    child.on('error', error => { console.log(JSON.stringify({ error: error.code })); });
    let out = '';
    child.stdout.on('data', chunk => {
      out += chunk;
      const line = out.split('\\n').find(entry => entry.includes('"id":1'));
      if (line) { console.log(line); child.stdin.end(); }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'authenticate', params: { methodId: 'oauth-personal' } }) + '\\n');
  `;
  const root = mkdtempSync(path.join(os.tmpdir(), 'flujo-standin-preload-'));
  const spawnLog = path.join(root, 'spawns.jsonl');
  try {
    const result = spawnSync(process.execPath, ['--require', preload, '-e', script], {
      encoding: 'utf8', timeout: 20_000, env: { ...process.env, FLUJO_STANDIN_SPAWN_LOG: spawnLog },
    });
    const notes = readFileSync(spawnLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { output: result.stdout.trim(), notes };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('agy stand-in preload for throwaway checks', () => {
  it('replaces agy on the Google account with the scripted stand-in, which is not signed in', () => {
    const { output, notes } = startAgy(path.join('data', 'antigravity', 'account', 'gemini'));
    assert.deepEqual(notes.map(note => note.kind), ['account-acp-stand-in']);
    assert.deepEqual(JSON.parse(output), { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' } });
  });

  it('treats any profile that is not a key profile as the account', () => {
    const { notes } = startAgy(path.join('somewhere', 'else'));
    assert.deepEqual(notes.map(note => note.kind), ['account-acp-stand-in']);
  });

  it('leaves agy for a Gemini API key profile alone', () => {
    const { output, notes } = startAgy(path.join('data', 'antigravity', `key-${'a'.repeat(24)}`, 'gemini'));
    assert.deepEqual(notes.map(note => note.kind), ['key-profile-agy']);
    assert.deepEqual(JSON.parse(output), { error: 'ENOENT' });
  });
});
