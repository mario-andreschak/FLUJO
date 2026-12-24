import { spawnSync } from 'node:child_process';
import path from 'node:path';

// The deliberately abandoned files and patched fs live in their own process.
it.each(['released', 'open-await', 'open-failure-await', 'close-failure-await', 'stat-await', 'read-await'])('counts nothing for media I/O that outlives its write (%s)', mode => {
  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const Module = require('node:module');
    const ts = require('typescript');
    const root = process.cwd();
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function(name, ...args) {
      if (name.startsWith('@/')) name = path.join(root, 'src', name.slice(2));
      return resolve.call(this, name, ...args);
    };
    Module._extensions['.ts'] = function(module, filename) {
      module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
      }).outputText, filename);
    };
    const budget = require('./src/backend/execution/flow/modelTurnArchiveWriteBudget.ts');
    const mode = process.argv[1];
    let open = 0, stat = 0, read = 0, close = 0;
    let release, entered;
    const gate = new Promise(done => release = done);
    const reached = new Promise(done => entered = done);
    const handle = {
      stat: async () => { stat++; if (mode === 'stat-await') { entered(); await gate; } return { isFile: () => true, size: 1 }; },
      read: async (buffer, offset) => { read++; if (mode === 'read-await') { entered(); await gate; } return { bytesRead: offset ? 0 : 1 }; },
      close: async () => { close++; if (mode === 'close-failure-await') throw new Error('close uncertain'); }
    };
    fs.promises.open = async () => {
      open++;
      if (['open-await', 'open-failure-await', 'close-failure-await'].includes(mode)) {
        entered(); await gate;
        if (mode === 'open-failure-await') throw new Error('open failed');
      }
      return handle;
    };
    (async () => {
      let escaped, observed;
      await budget.withArchiveWriteMemory('history', async () => {
        if (mode.endsWith('-await')) {
          observed = budget.readArchiveLocalMedia('fixture').then(() => ({ ok: true }), error => ({ error }));
          await reached;
        } else {
          escaped = gate.then(() => budget.readArchiveLocalMedia('fixture'));
          observed = escaped.then(() => ({ ok: true }), error => ({ error }));
        }
      }, 'owned-only');
      assert.deepEqual(budget.getArchiveWritePressure(), { writers: 0, waiting: 0, bytes: 0 });
      release();
      const result = await observed;
      if (mode === 'open-failure-await') assert.equal(result.error?.message, 'open failed');
      else assert.equal(result.error?.code, mode === 'close-failure-await' ? 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP' : undefined);
      assert.equal(open, 1);
      assert.equal(close, mode === 'open-failure-await' ? 0 : 1);
      assert.deepEqual(budget.getArchiveWritePressure(), { writers: 0, waiting: 0, bytes: 0 });
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-e', script, mode], {
    cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', timeout: 10_000,
    maxBuffer: 256 * 1024,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
});
