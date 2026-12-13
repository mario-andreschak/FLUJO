// An install folder from an earlier Windows setup is a FLUJO source checkout
// that also holds the owner's data. Moving it to the ready-made package must
// remove only program files, and nothing at all when the owner changed it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLAN_FILE, retireSourceCheckout } from './retire-source-checkout.mjs';

const script = fileURLToPath(new URL('./retire-source-checkout.mjs', import.meta.url));
const OFFICIAL = 'https://github.com/mario-andreschak/FLUJO.git';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function write(root, relative, content = relative) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** An installed checkout as setup left it: tracked program, build output and the owner's data. */
function installedCheckout(t) {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'flujo-retire-'));
  t.after(() => {
    assert.equal(path.dirname(sandbox), path.resolve(tmpdir()));
    rmSync(sandbox, { recursive: true, force: true });
  });
  const root = path.join(sandbox, 'FLUJO install');
  mkdirSync(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Retire Test');
  git(root, 'config', 'user.email', 'retire@example.invalid');
  write(root, 'package.json', '{"name":"flujo-ai","workspaces":["mcp-servers/bash"]}\n');
  write(root, '.gitignore', 'node_modules/\n.next\n.env.local\n/workspaces/\n/mcp-servers/*\n!/mcp-servers/bash/\ndist\n');
  write(root, 'src/app/page.tsx');
  write(root, 'docs/start-here/install.md');
  write(root, 'db/.gitkeep', '');
  write(root, 'mcp-servers/bash/package.json', '{"name":"@mario.andreschak/mcp-bash"}\n');
  write(root, 'mcp-servers/bash/src/index.ts');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'release');
  git(root, 'remote', 'add', 'origin', OFFICIAL);
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  // Build output and the owner's data, all ignored by Git.
  write(root, 'node_modules/next/package.json');
  write(root, 'mcp-servers/bash/dist/index.js');
  write(root, '.next/BUILD_ID');
  write(root, '.next/storage/legacy.json', 'old data');
  write(root, 'workspaces/default-workspace/db/flows.json', 'my flows');
  write(root, 'mcp-servers/my-server/index.js', 'my server');
  write(root, '.env.local', 'OPENAI_BASE_URL=http://example.invalid\n');
  write(root, 'db/models.json', 'my models');
  write(root, 'screenshots/shot.png', 'an older data folder Git does not ignore');
  write(root, 'app/package.json', '{"private":true}');
  write(root, 'app/node_modules/flujo-ai/package.json', '{"name":"flujo-ai"}');
  // A dependency link that points outside the folder must be removed as a link only.
  const outside = path.join(sandbox, 'outside');
  write(outside, 'keep.txt', 'not part of FLUJO');
  symlinkSync(outside, path.join(root, 'node_modules', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  return { root, outside };
}

const userData = {
  'workspaces/default-workspace/db/flows.json': 'my flows',
  'mcp-servers/my-server/index.js': 'my server',
  '.env.local': 'OPENAI_BASE_URL=http://example.invalid\n',
  'db/models.json': 'my models',
  'screenshots/shot.png': 'an older data folder Git does not ignore',
  '.next/storage/legacy.json': 'old data',
  'app/package.json': '{"private":true}',
  'app/node_modules/flujo-ai/package.json': '{"name":"flujo-ai"}',
};

function assertUserDataKept(root) {
  for (const [relative, content] of Object.entries(userData)) {
    assert.equal(readFileSync(path.join(root, relative), 'utf8'), content, relative);
  }
}

test('an untouched checkout loses its program files and keeps every user file', async (t) => {
  const { root, outside } = installedCheckout(t);
  const result = await retireSourceCheckout(root, { keep: ['app'] });
  assert.equal(result.state, 'retired', JSON.stringify(result));
  assertUserDataKept(root);
  for (const gone of ['.git', 'package.json', 'src', 'docs', 'node_modules', 'mcp-servers/bash', '.next/BUILD_ID', 'db/.gitkeep', PLAN_FILE]) {
    assert.equal(existsSync(path.join(root, gone)), false, gone);
  }
  assert.deepEqual(readdirSync(root).sort(), ['.env.local', '.next', 'app', 'db', 'mcp-servers', 'screenshots', 'workspaces']);
  assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'not part of FLUJO');
});

for (const [scenario, change, reason] of [
  ['a changed file', root => write(root, 'src/app/page.tsx', 'my edit'), /changed files/],
  ['a changed file in a data folder', root => write(root, 'db/.gitkeep', 'tracked, then changed'), /changed files/],
  ['a new file inside a bundled tool server', root => write(root, 'mcp-servers/bash/mine.js'), /new files in a bundled tool server/],
  ['a local commit', root => { write(root, 'mine.txt'); git(root, 'add', '.'); git(root, 'commit', '-m', 'mine'); }, /only in this folder/],
  ['stashed work', root => { write(root, 'src/app/page.tsx', 'stash me'); git(root, 'stash'); }, /stashed work/],
  ['another origin', root => git(root, 'remote', 'set-url', 'origin', 'https://github.com/someone/fork.git'), /official FLUJO repository/],
]) {
  test(`a checkout with ${scenario} stays exactly as it is`, async (t) => {
    const { root } = installedCheckout(t);
    change(root);
    const before = git(root, 'status', '--porcelain', '--ignored');
    const result = await retireSourceCheckout(root, { keep: ['app'] });
    assert.equal(result.state, 'kept');
    assert.match(result.reason, reason);
    assert.equal(result.removed, 0);
    assert.equal(git(root, 'status', '--porcelain', '--ignored'), before);
    assert.ok(existsSync(path.join(root, 'node_modules/next/package.json')));
    assert.equal(existsSync(path.join(root, PLAN_FILE)), false);
    assertUserDataKept(root);
  });
}

test('files the owner added stay in place while the program files go', async (t) => {
  const { root } = installedCheckout(t);
  write(root, 'runtime-handover.md', 'my notes');
  write(root, 'docs/my-own-guide.md', 'my guide');
  const result = await retireSourceCheckout(root, { keep: ['app'] });
  assert.equal(result.state, 'retired', JSON.stringify(result));
  assert.deepEqual(result.ownFiles.sort(), ['docs/my-own-guide.md', 'runtime-handover.md']);
  assert.equal(readFileSync(path.join(root, 'runtime-handover.md'), 'utf8'), 'my notes');
  assert.equal(readFileSync(path.join(root, 'docs/my-own-guide.md'), 'utf8'), 'my guide');
  assert.equal(existsSync(path.join(root, 'docs/start-here/install.md')), false);
  assert.equal(existsSync(path.join(root, '.git')), false);
  assertUserDataKept(root);
});

test('a folder without a checkout is left alone', async (t) => {
  const { root } = installedCheckout(t);
  rmSync(path.join(root, '.git'), { recursive: true, force: true });
  const result = await retireSourceCheckout(root, { keep: ['app'] });
  assert.equal(result.state, 'none');
  assert.ok(existsSync(path.join(root, 'src/app/page.tsx')));
});

test('a run stopped after Git was removed is finished from the saved plan', async (t) => {
  const { root } = installedCheckout(t);
  const files = git(root, 'ls-files').split(/\r?\n/).filter(Boolean);
  writeFileSync(path.join(root, PLAN_FILE), JSON.stringify({ version: 1, files }));
  rmSync(path.join(root, '.git'), { recursive: true, force: true });
  const result = await retireSourceCheckout(root, { keep: ['app'] });
  assert.equal(result.state, 'retired', JSON.stringify(result));
  assert.equal(existsSync(path.join(root, 'src')), false);
  assert.equal(existsSync(path.join(root, PLAN_FILE)), false);
  assertUserDataKept(root);
});

test('the command line reports a machine-readable result and refuses a relative folder', (t) => {
  const { root } = installedCheckout(t);
  const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const relative = run(['FLUJO']);
  assert.equal(relative.status, 2);
  assert.match(relative.stderr, /absolute path/);
  const result = run([root, '--keep', 'app']);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split(/\r?\n/).find(text => text.startsWith('RETIRE_RESULT '));
  assert.equal(JSON.parse(line.slice('RETIRE_RESULT '.length)).state, 'retired');
  assert.match(result.stdout, /Your data stayed in place/);
  assertUserDataKept(root);
});
