import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { instanceEnv } from './flujo-drive.mjs';
import { drillEnvironment } from './maintainer-drill.mjs';
import { hostEnvironment } from './packaged-acceptance/targets.mjs';
import { UNCOUNTED_CONTAINER, UNCOUNTED_INSTANCE, leaveUncounted, ownStartValues } from './uncounted-instance.mjs';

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
/** A FLUJO that is installed for a check stays as a person has it, but for the signal. */
const isInstalled = (name) => /\.(?:ps1|ya?ml)$/.test(name);
const switchedOff = (name, scope) => {
  const text = withoutComments(scope);
  return /\.\.\.UNCOUNTED_|\b(?:leaveUncounted|instanceEnv|drillEnvironment|hostEnvironment)\(/.test(text)
    || (/FLUJO_TELEMETRY_URL/.test(text) && (isInstalled(name) || /NO_UPDATE_NOTIFIER/.test(text)));
};

test('a FLUJO that a script or workflow starts does not count as a daily user and looks for no newer version', () => {
  const starting = [...files('scripts', /\.(?:[cm]js|ps1)$/), ...files('desktop/scripts', /\.(?:[cm]js|ps1)$/), ...files('.github/workflows', /\.ya?ml$/)]
    .flatMap((name) => startsOf(name, readFileSync(path.join(ROOT, name), 'utf8').replaceAll('\r\n', '\n')).map((start) => ({ name, ...start })));
  for (const known of ['scripts/flujo-drive.mjs', 'scripts/fleet-instances.mjs', 'scripts/smoke-container-image.mjs', 'scripts/release-sweep/run.mjs',
    'scripts/persona-browser-acceptance/next-process.cjs', 'scripts/mcp-subscriptions-process.cjs', 'scripts/smoke-cloud-worker.mjs',
    'scripts/verify-windows-install.ps1', 'desktop/scripts/verify-windows-app.ps1', '.github/workflows/publish-image.yml']) {
    assert.ok(starting.some(({ name }) => name === known), `${known} starts FLUJO, but this check no longer sees it`);
  }
  assert.deepEqual(starting.filter(({ name, scope }) => !switchedOff(name, scope)).map(({ name, line }) => `${name}: ${line.trim()}`), [],
    'These start FLUJO and would count as a daily user, or show that there is a newer version in the middle of a check. Add ...UNCOUNTED_INSTANCE to its environment, or ...UNCOUNTED_CONTAINER to `docker run` (scripts/uncounted-instance.mjs).');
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
    ['a.cjs', "process.env.FLUJO_TELEMETRY_URL = 'http://127.0.0.1:9';\nstartServer({ dir: process.cwd(), port });"],
    ['a.yml', '          docker run -d --name x flujo'],
    ['a.yml', '      - run: npm start'],
  ];
  for (const [name, text] of forgotten) {
    const starts = startsOf(name, text);
    assert.equal(starts.length, 1, text);
    assert.equal(switchedOff(name, starts[0].scope), false, text);
  }
});

const LAUNCHER = /^(?!\s*(?:\*|\/\/)).*\[(?:path\.join\([^\]]*)?'(?:scripts\/)?launch-next\.mjs'\)?,/m;
const keepsItsOwnStart = (text) => /\.\.\.ownStartValues\(|\b(?:instanceEnv|hostEnvironment)\(/.test(withoutComments(text));

test('a FLUJO that a script starts from the checkout keeps what it starts with in its own data folder', () => {
  const starting = files('scripts', /\.[cm]js$/).map((name) => ({ name, text: readFileSync(path.join(ROOT, name), 'utf8').replaceAll('\r\n', '\n') })).filter(({ text }) => LAUNCHER.test(text));
  for (const known of ['scripts/flujo-drive.mjs', 'scripts/first-journey/production.mjs', 'scripts/release-sweep/run.mjs', 'scripts/fleet-instances.mjs']) {
    assert.ok(starting.some(({ name }) => name === known), `${known} starts FLUJO, but this check no longer sees it`);
  }
  assert.deepEqual(starting.filter(({ text }) => !keepsItsOwnStart(text)).map(({ name }) => name), [],
    'These FLUJOs read the .env.local of the checkout, and a check that changes something in Settings changes that file. Add ...ownStartValues(<its data folder>) to the environment (scripts/uncounted-instance.mjs).');
  assert.equal(keepsItsOwnStart("// ...ownStartValues(dataDir)\nspawn(process.execPath, ['scripts/launch-next.mjs', 'start'], { env: { FLUJO_DATA_DIR: dataDir } });"), false);
  assert.deepEqual(ownStartValues(ROOT), { FLUJO_DATA_DIR: ROOT, FLUJO_BOOTSTRAP_DIR: ROOT, __NEXT_PROCESSED_ENV: 'true' });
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
  const own = { [SWITCH]: 'http://127.0.0.1:5/stand-in' };
  leaveUncounted(own);
  assert.deepEqual(own, { ...UNCOUNTED_INSTANCE, [SWITCH]: 'http://127.0.0.1:5/stand-in' });
  assert.ok(UNCOUNTED_CONTAINER.includes(`${SWITCH}=${UNCOUNTED_INSTANCE[SWITCH]}`));
  assert.equal(instanceEnv({ [SWITCH]: 'http://127.0.0.1:5/stand-in' }, { dataDir: 'data', port: 5000 }, () => {})[SWITCH], 'http://127.0.0.1:5/stand-in',
    'a check of the signal itself may name its own stand-in');
});
