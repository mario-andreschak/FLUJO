'use strict';
// Loaded into FLUJO's server by lots-of-data-acceptance.mjs (NODE_OPTIONS --require). Four times a second it writes how
// long the server was blocked since the last line and how much memory it holds. FLUJO itself knows nothing of it.
const fs = require('node:fs');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const folder = process.env.FLUJO_WATCH_SERVER_DIR;
if (folder && process.argv.slice(1).some((argument) => /[\\/]next[\\/]dist[\\/]/.test(argument))) {
  const RESOLUTION = 10;
  const file = path.join(folder, `${process.pid}.jsonl`);
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION });
  delay.enable();
  setInterval(() => {
    const { rss, heapUsed } = process.memoryUsage();
    const blockedMs = Math.max(0, Math.round(delay.max / 1e6 - RESOLUTION));
    delay.reset();
    fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), blockedMs, rss, heapUsed })}\n`);
  }, 250).unref();
}
