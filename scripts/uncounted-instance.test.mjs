import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { instanceEnv } from './flujo-drive.mjs';
import { drillEnvironment } from './maintainer-drill.mjs';
import { hostEnvironment } from './packaged-acceptance/targets.mjs';
import { UNCOUNTED_CONTAINER, UNCOUNTED_INSTANCE } from './uncounted-instance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SWITCH = 'FLUJO_TELEMETRY_URL';

const files = (folder, ending) => readdirSync(path.join(ROOT, folder), { recursive: true })
  .map((name) => `${folder}/${name.replaceAll('\\', '/')}`)
  .filter((name) => ending.test(name) && !/\.test\.[cm]?js$|\/node_modules\/|\/fixtures\/|\/\./.test(name));

/** The places in a script or workflow that start FLUJO, each with the text that has to switch the signal off. */
function startsOf(name, text) {
  if (/\.ya?ml$/.test(name)) {
    return [...text.matchAll(/^.*(?:docker run (?=.*(?:-d|--detach)\b)|\bnpm (?:start|run (?:dev|start))\b|\b(?:launch-next|flujo)\.mjs\b).*$/gm)]
      .map(([line]) => ({ line, scope: line })).filter(({ line }) => !/^\s*#|--network none/.test(line));
  }
  if (/\.ps1$/.test(name)) return [...text.matchAll(/^.*Start-Process.*(?:\$launcher|\$program)\b.*$/gm)].map(([line]) => ({ line, scope: text }));
  const servers = [...text.matchAll(/^(?!\s*(?:\*|\/\/)).*(?:\[(?:path\.join\([^\]]*)?'(?:scripts\/)?launch-next\.mjs'\)?,|'bin', 'flujo\.mjs'\)).*$/gm)]
    .map(([line]) => ({ line, scope: text }));
  const containers = [...text.matchAll(/\['(?:run', '(?:-d|--detach)|create', '--(?:name|pull)[^']*)'[\s\S]*?\]\)/g)].map(([call]) => ({ line: call.split('\n')[0], scope: call }))
    .filter(({ scope }) => !/'--network', 'none'/.test(scope));
  const direct = [...text.matchAll(/^(?!\s*(?:\*|\/\/)).*\b(?:startServer|next)\(\{ ?(?:dir|dev)\b.*$/gm)].map(([line]) => ({ line, scope: text }));
  return [...servers, ...direct, ...containers];
}

const withoutComments = (scope) => scope.replace(/^\s*(?:\/\/|\/?\*|#).*$/gm, '');
const switchedOff = (scope) => /FLUJO_TELEMETRY_URL|\.\.\.UNCOUNTED_|\b(?:instanceEnv|drillEnvironment|hostEnvironment)\(/.test(withoutComments(scope));

test('a FLUJO that a script or workflow starts does not count as a daily user', () => {
  const starting = [...files('scripts', /\.(?:[cm]js|ps1)$/), ...files('desktop/scripts', /\.(?:[cm]js|ps1)$/), ...files('.github/workflows', /\.ya?ml$/)]
    .flatMap((name) => startsOf(name, readFileSync(path.join(ROOT, name), 'utf8').replaceAll('\r\n', '\n')).map((start) => ({ name, ...start })));
  for (const known of ['scripts/flujo-drive.mjs', 'scripts/fleet-instances.mjs', 'scripts/smoke-container-image.mjs', 'scripts/release-sweep/run.mjs',
    'scripts/persona-browser-acceptance/next-process.cjs', 'scripts/mcp-subscriptions-process.cjs', 'scripts/smoke-cloud-worker.mjs',
    'scripts/verify-windows-install.ps1', 'desktop/scripts/verify-windows-app.ps1', '.github/workflows/publish-image.yml']) {
    assert.ok(starting.some(({ name }) => name === known), `${known} starts FLUJO, but this check no longer sees it`);
  }
  assert.deepEqual(starting.filter(({ scope }) => !switchedOff(scope)).map(({ name, line }) => `${name}: ${line.trim()}`), [],
    'These start FLUJO and would count as a daily user. Add ...UNCOUNTED_INSTANCE to its environment, or ...UNCOUNTED_CONTAINER to `docker run` (scripts/uncounted-instance.mjs).');
});

test('a new script that forgets the switch is found', () => {
  const forgotten = [
    ['a.mjs', "spawn(process.execPath, ['scripts/launch-next.mjs', 'start'], { env: process.env });"],
    ['a.mjs', "const args = [path.join(application, 'scripts', 'launch-next.mjs'), 'start'];"],
    ['a.mjs', "const entry = path.join(root, 'bin', 'flujo.mjs');"],
    ['a.mjs', "await docker(['run', '--detach', '--name', name, image]);"],
    ['a.mjs', "await docker(['create', '--pull=never', '--name', name, image]);"],
    ['a.cjs', "startServer({ dir: process.cwd(), isDev: false, port });"],
    ['a.mjs', "// ...UNCOUNTED_INSTANCE is for tests\nconst app = next({ dev: true });"],
    ['a.yml', '          docker run -d --name x flujo'],
    ['a.yml', '      - run: npm start'],
  ];
  for (const [name, text] of forgotten) {
    const starts = startsOf(name, text);
    assert.equal(starts.length, 1, text);
    assert.equal(switchedOff(starts[0].scope), false, text);
  }
});

test('the shared environments of throwaway instances carry the switch', () => {
  const inherited = { PATH: process.env.PATH };
  for (const env of [
    instanceEnv(inherited, { dataDir: 'data', port: 5000 }, () => {}),
    drillEnvironment(inherited, 'sandbox'),
    hostEnvironment({ sandbox: 'sandbox', dataDir: 'data', sandboxPort: 5001, inherited }),
  ]) {
    assert.equal(env[SWITCH], UNCOUNTED_INSTANCE[SWITCH]);
    assert.ok(env.NO_UPDATE_NOTIFIER, 'a throwaway FLUJO never looks for newer versions');
  }
  assert.ok(UNCOUNTED_CONTAINER.includes(`${SWITCH}=${UNCOUNTED_INSTANCE[SWITCH]}`));
  assert.equal(instanceEnv({ [SWITCH]: 'http://127.0.0.1:5/stand-in' }, { dataDir: 'data', port: 5000 }, () => {})[SWITCH], 'http://127.0.0.1:5/stand-in',
    'a check of the signal itself may name its own stand-in');
});
