/** An npm that knows one package. What it answers stands in registry.json next to its working folder's data root. */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const root = process.cwd().split(`${path.sep}versions${path.sep}`)[0];
const { newest, fails, hangs } = JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8'));
fs.appendFileSync(path.join(root, 'npm.log'), `${JSON.stringify({ args, env: process.env })}\n`);

if (fails) {
  console.error(fails);
  process.exit(1);
}
if (args[0] === 'view') console.log(newest);
if (args[0] === 'install') {
  if (hangs) setInterval(() => {}, 1_000);
  else {
    const folder = path.join(args[args.indexOf('--prefix') + 1], 'node_modules', 'flujo-ai');
    fs.mkdirSync(path.join(folder, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(folder, '.next'));
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ version: newest }));
    fs.writeFileSync(path.join(folder, '.next', 'BUILD_ID'), `build-${newest}`);
    fs.writeFileSync(path.join(folder, 'bin', 'flujo.mjs'), '');
    fs.writeFileSync(path.join(folder, 'bin', 'node-runtime-update.mjs'), '');
  }
}
