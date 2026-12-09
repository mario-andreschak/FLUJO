import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const preload = fileURLToPath(new URL('./agy-standin-preload.cjs', import.meta.url));
const runtimeModule = fileURLToPath(new URL('../bin/antigravity-runtime.cjs', import.meta.url));

/** Runs a script in a process with the preload and returns its output and the agy starts it noted. */
function runWithPreload(script, env = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'flujo-standin-preload-'));
  const spawnLog = path.join(root, 'spawns.jsonl');
  try {
    const result = spawnSync(process.execPath, ['--require', preload, '-e', script], {
      encoding: 'utf8', timeout: 20_000, env: { ...process.env, FLUJO_STANDIN_AGY: '', ...env, FLUJO_STANDIN_SPAWN_LOG: spawnLog },
    });
    const notes = existsSync(spawnLog) ? readFileSync(spawnLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    return { output: result.stdout.trim(), notes };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Starts "agy" for a profile in a process with the preload and returns what answered `authenticate`. */
function startAgy(profileDir, extra = []) {
  return runWithPreload(`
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
  `);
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

  it('answers a Gemini API key profile with the scripted peer when no checked agy is named', () => {
    const { output, notes } = startAgy(path.join('data', 'antigravity', `key-${'a'.repeat(24)}`, 'gemini'));
    assert.deepEqual(notes.map(note => note.kind), ['key-profile-acp-stand-in']);
    assert.deepEqual(JSON.parse(output), { jsonrpc: '2.0', id: 1, result: {} });
  });

  it('answers FLUJO\'s runtime check without running the agy FLUJO found', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'flujo-standin-runtime-'));
    try {
      const found = process.platform === 'win32' ? path.join(folder, 'agy', 'bin', 'agy.exe') : path.join(folder, '.local', 'bin', 'agy');
      mkdirSync(path.dirname(found), { recursive: true });
      writeFileSync(found, 'not a program: running it would fail');
      const script = `require(${JSON.stringify(runtimeModule)}).resolveRuntime({ install: false })
        .then(runtime => console.log(JSON.stringify(runtime)), error => console.log(JSON.stringify({ error: error.code })));`;
      const { output, notes } = runWithPreload(script, { LOCALAPPDATA: folder, HOME: folder, PATH: path.dirname(process.execPath) });
      assert.deepEqual(JSON.parse(output), { binary: found, version: '1.5.22' });
      assert.deepEqual(notes.map(note => note.kind), ['agy-cli-stand-in', 'agy-cli-stand-in']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses Google\'s installer', () => {
    const script = `require('node:child_process').execFile(${JSON.stringify(path.join(os.tmpdir(), 'no-such-folder', 'bash'))},
      ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], (error, stdout, stderr) => console.log(JSON.stringify({ code: error?.code, stderr })));`;
    const { output, notes } = runWithPreload(script);
    assert.deepEqual(JSON.parse(output), { code: 1, stderr: 'Google\'s agy installer does not run in a throwaway FLUJO.\n' });
    assert.deepEqual(notes.map(note => note.kind), ['installer-refused']);
  });

  it('refuses to load with a checked agy that is not an absolute agy path', () => {
    const result = spawnSync(process.execPath, ['--require', preload, '-e', ''], {
      encoding: 'utf8', timeout: 20_000, env: { ...process.env, FLUJO_STANDIN_AGY: 'agy.exe' },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /FLUJO_STANDIN_AGY must be the absolute path/);
  });
});
