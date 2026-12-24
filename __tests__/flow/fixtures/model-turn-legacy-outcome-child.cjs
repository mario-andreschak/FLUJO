// Actual Source boundary under a declared 128 MiB heap / 512 MiB RSS budget.
const fs = require('node:fs');
const path = require('node:path');
const { createReadStream } = fs;
const { createGunzip } = require('node:zlib');
const root = path.resolve(__dirname, '../../..');
const fixture = path.resolve(process.argv[2]);
process.env.FLUJO_DATA_DIR = path.join(fixture, 'runtime');
require('../../helpers/runSources.cjs');
const archive = require(path.join(root, 'src/backend/execution/flow/modelTurnArchive.ts'));
const budget = require(path.join(root, 'src/backend/execution/flow/modelTurnArchiveReadBudget.ts'));
archive._setModelTurnArchiveDirForTests(fixture);
const file = path.join(fixture, 'conversation/dispatch.json.gz');
(async () => {
  let peakRss = process.memoryUsage().rss;
  const observe = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 10);
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      await archive.updateModelDispatchOutcome('conversation', 'dispatch', 'completed');
      global.gc?.();
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    let start = '';
    for await (const chunk of createReadStream(file).pipe(createGunzip())) { start = chunk.toString('utf8', 0, 400); break; }
    process.stdout.write(JSON.stringify({ attempts: 6, activeReads: budget.getModelTurnArchiveReadDiagnostics().activeReads,
      outcome: /"outcome":"(\w+)"/.exec(start)?.[1], peakRss }) + '\n');
  } finally { clearInterval(observe); }
})().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
