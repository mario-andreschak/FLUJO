// Stands in for bin/flujo.mjs: the same messages and a small web server, steered by PLAY.
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';

const play = process.env.PLAY;
const say = (message) => new Promise((resolve) => process.send(message, resolve));
console.log(`launched ${play} as ${process.pid}`);
appendFileSync(process.env.STARTS, 'x');

if (play === 'shared') {
  await say({ type: 'flujo:running', url: process.env.SHARED_URL });
  process.exit(0);
}
if (play === 'broken') process.exit(3);

if (play === 'deaf-tree' && process.env.CHILD_PID_FILE) {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  writeFileSync(process.env.CHILD_PID_FILE, String(grandchild.pid));
}

const server = http.createServer((_request, response) => response.end('FLUJO'));
server.listen(0, '127.0.0.1', () => void say({ type: 'flujo:starting', url: `http://127.0.0.1:${server.address().port}` }));
if (play !== 'deaf' && play !== 'deaf-tree') {
  const stop = () => { appendFileSync(process.env.STARTS, 's'); process.exit(0); };
  process.on('message', ({ type }) => { if (type === 'flujo:stop') stop(); });
  process.on('disconnect', stop);
}
