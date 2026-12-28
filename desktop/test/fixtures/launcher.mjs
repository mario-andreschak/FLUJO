// Stands in for bin/flujo.mjs: the same messages and a small web server, steered by PLAY.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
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
if (play === 'asks for a start' && readFileSync(process.env.STARTS, 'utf8').length <= 6) process.exit(Number(process.env.ENDS_WITH));
if (play === 'link to nowhere') {
  await say({ type: 'flujo:linkToNowhere', link: '/home/me/.flujo', target: '/media/disk/flujo' });
  process.exit(1);
}

if (play === 'deaf') {
  const tool = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  console.log(`started tool ${tool.pid}`);
}

const startedAt = Date.now();
const starts = () => play === 'never answers' || (play === 'answers late' && Date.now() - startedAt < 1_000);
const server = http.createServer((_request, response) => { if (starts()) response.statusCode = 503; response.end('FLUJO'); });
server.listen(0, '127.0.0.1', () => void say({ type: 'flujo:starting', url: `http://127.0.0.1:${server.address().port}` }));
if (play !== 'deaf') {
  const stop = () => { appendFileSync(process.env.STARTS, 's'); process.exit(0); };
  process.on('message', ({ type }) => { if (type === 'flujo:stop') stop(); });
  process.on('disconnect', stop);
  if (play === 'starts with the computer') {
    process.on('message', ({ type, starts }) => { if (type === 'flujo:startsWithComputer') console.log(`starts ${starts}`); });
    void say({ type: 'flujo:startWithComputer' });
    void say({ type: 'flujo:startWithComputer', wanted: true });
  }
  if (play === 'full disk') {
    let tries = 0;
    void say({ type: 'flujo:notSaved', texts: ['a chat'] });
    process.on('message', ({ type }) => {
      if (type === 'flujo:saveNow') void say({ type: 'flujo:notSaved', texts: ++tries < 2 ? ['a chat'] : undefined });
    });
  }
}
