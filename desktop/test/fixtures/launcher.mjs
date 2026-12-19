// Stands in for bin/flujo.mjs: the same messages and a small web server, steered by PLAY.
import { appendFileSync } from 'node:fs';
import http from 'node:http';

const play = process.env.PLAY;
const say = (message) => new Promise((resolve) => process.send(message, resolve));
console.log(`launched ${play}`);
appendFileSync(process.env.STARTS, 'x');

if (play === 'shared') {
  await say({ type: 'flujo:running', url: process.env.SHARED_URL });
  process.exit(0);
}
if (play === 'broken') process.exit(3);

const server = http.createServer((request, response) => {
  if (request.url === '/crash') process.exit(1);
  response.end('FLUJO');
});
server.listen(0, '127.0.0.1', () => void say({ type: 'flujo:starting', url: `http://127.0.0.1:${server.address().port}` }));
if (play !== 'deaf') {
  const stop = () => { appendFileSync(process.env.STARTS, 's'); process.exit(0); };
  process.on('message', ({ type }) => { if (type === 'flujo:stop') stop(); });
  process.on('disconnect', stop);
}
