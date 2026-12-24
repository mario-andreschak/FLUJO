import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const tracer = require.resolve('next/dist/compiled/@vercel/nft');
const preload = fileURLToPath(new URL('./exclude-workspaces-from-next-glob.cjs', import.meta.url));
test('a Codex runtime home equal to the build project fails instead of hiding application assets', () => {
  const result = spawnSync(process.execPath, ['--require', preload, '-e', ''], {
    cwd: process.cwd(), env: { ...process.env, CODEX_HOME: process.cwd() }, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Codex runtime home cannot be the build project/);
});
const child = String.raw`
  const fs = require('node:fs');
  const path = require('node:path');
  const workspaceRoot = path.join(process.cwd(), 'workspaces');
  const codexRoot = path.join(process.argv[3] || process.cwd(), '.codex');
  require('node:os').homedir = () => process.argv[3] || process.cwd();
  let reads = 0;
  let tracing = true;
  for (const [object, method] of [[fs, 'readdir'], [fs, 'readdirSync'], [fs.promises, 'readdir']]) {
    const original = object[method];
    object[method] = function(candidate, ...args) {
      const relative = path.relative(workspaceRoot, String(candidate));
      const codexRelative = path.relative(codexRoot, String(candidate));
      if (tracing && ([relative, codexRelative].some(value => value === '' || (!value.startsWith('..') && !path.isAbsolute(value))))) reads++;
      return original.call(this, candidate, ...args);
    };
  }
  require(process.argv[1]);
  const { nodeFileTrace } = require(process.argv[2]);
  nodeFileTrace(['entry.cjs'], { base: process.cwd(), processCwd: process.cwd() }).then(async result => {
    tracing = false;
    console.log(JSON.stringify({
      reads,
      files: [...result.fileList].map(file => file.replaceAll('\\', '/')),
      ordinarySync: fs.readdirSync(workspaceRoot),
      ordinaryAsync: await fs.promises.readdir(workspaceRoot),
      ordinaryCodex: await fs.promises.readdir(codexRoot),
    }));
  }).catch(error => { console.error(error); process.exitCode = 1; });
`;

test('a managed checkout under the Codex home keeps its assets while pruning private siblings', (t) => {
  const temporary = path.resolve(tmpdir());
  const home = mkdtempSync(path.join(temporary, 'flujo-next-trace-test-'));
  t.after(() => {
    assert.equal(path.dirname(home), temporary);
    assert.ok(path.basename(home).startsWith('flujo-next-trace-test-'));
    rmSync(home, { recursive: true, force: true });
  });
  const project = path.join(home, '.codex', 'worktrees', 'owned-project');
  mkdirSync(path.join(project, 'assets'), { recursive: true });
  mkdirSync(path.join(project, 'workspaces', 'default'), { recursive: true });
  mkdirSync(path.join(home, '.codex', 'private'), { recursive: true });
  writeFileSync(path.join(home, '.codex', 'private', 'auth.json'), 'private runtime fixture');
  writeFileSync(path.join(project, 'assets', 'template.txt'), 'required dynamic asset');
  writeFileSync(path.join(project, 'dependency.cjs'), 'module.exports = 42;');
  writeFileSync(path.join(project, 'entry.cjs'), `
    const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
    fs.readdirSync(path.join(os.homedir(), '.codex'));
    fs.readFileSync(path.join(process.cwd(), 'assets', process.env.DYNAMIC_FILE));
    require('./dependency.cjs');
  `);
  const result = spawnSync(process.execPath, ['-e', child, preload, tracer, home], {
    cwd: project, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(report.files.includes('assets/template.txt'));
  assert.ok(report.files.includes('dependency.cjs'));
  assert.ok(!report.files.some(file => file.includes('private/auth.json')));
  assert.deepEqual(report.ordinaryCodex.sort(), ['private', 'worktrees']);
});

test('Next tracer skips git data and checkouts nested in the project', (t) => {
  const temporary = path.resolve(tmpdir());
  const root = mkdtempSync(path.join(temporary, 'flujo-next-trace-test-'));
  t.after(() => {
    assert.equal(path.dirname(root), temporary);
    assert.ok(path.basename(root).startsWith('flujo-next-trace-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  const write = (relative, content) => {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write('.git/HEAD', 'ref: refs/heads/main');
  write('.claude/worktrees/agent-1/.git', 'gitdir: elsewhere');
  write('.claude/worktrees/agent-1/node_modules/copy/index.js', 'module.exports = 1;');
  write('.claude/skills/skill.md', 'kept');
  write('assets/template.txt', 'Required application asset');
  write('entry.cjs', `
    const fs = require('node:fs'), path = require('node:path');
    fs.readFileSync(path.join(process.cwd(), process.env.DYNAMIC_DIRECTORY, 'assets', process.env.DYNAMIC_FILE));
    fs.readFileSync(path.join(__dirname, 'assets', 'template.txt'));
  `);
  const probe = String.raw`
    const fs = require('node:fs'), path = require('node:path');
    const hidden = [path.join(process.cwd(), '.git'), path.join(process.cwd(), '.claude', 'worktrees', 'agent-1')];
    let reads = 0, tracing = true;
    for (const [object, method] of [[fs, 'readdir'], [fs, 'readdirSync'], [fs.promises, 'readdir']]) {
      const original = object[method];
      object[method] = function(candidate, ...args) {
        if (tracing && hidden.some(dir => !path.relative(dir, String(candidate)).startsWith('..'))) reads++;
        return original.call(this, candidate, ...args);
      };
    }
    require(process.argv[1]);
    require(process.argv[2]).nodeFileTrace(['entry.cjs'], { base: process.cwd(), processCwd: process.cwd() }).then(result => {
      tracing = false;
      console.log(JSON.stringify({ reads, files: [...result.fileList].map(file => file.replaceAll('\\', '/')),
        ordinary: fs.readdirSync(hidden[1]).sort() }));
    }).catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-e', probe, preload, tracer], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.reads, 0, 'The tracer must not walk git data or nested checkouts');
  assert.ok(report.files.includes('assets/template.txt'));
  assert.ok(!report.files.some(file => file.startsWith('.git/') || file.startsWith('.claude/worktrees/')));
  assert.deepEqual(report.ordinary, ['.git', 'node_modules'], 'Application filesystem access remains unchanged');
});

test('Next tracer does not walk installed packages for a project-wide glob, and still finds what a package reads', (t) => {
  const temporary = path.resolve(tmpdir());
  const root = mkdtempSync(path.join(temporary, 'flujo-next-trace-test-'));
  t.after(() => {
    assert.equal(path.dirname(root), temporary);
    assert.ok(path.basename(root).startsWith('flujo-next-trace-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  const write = (relative, content) => {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write('plugins/first/assets/template.txt', 'Required application asset');
  write('node_modules/unused/deep/file.txt', 'never needed');
  write('node_modules/fonts/data/a.bin', 'read by the package');
  write('node_modules/fonts/node_modules/nested/b.bin', 'left out by nft itself');
  write('node_modules/fonts/index.js', `
    require('node:fs').readFileSync(require('node:path').join(__dirname, 'data', process.env.FONT));
  `);
  write('entry.cjs', `
    const fs = require('node:fs'), path = require('node:path');
    require('fonts');
    fs.readFileSync(path.join(process.cwd(), process.env.DYNAMIC_DIRECTORY, 'assets', process.env.DYNAMIC_FILE));
  `);
  const probe = String.raw`
    const fs = require('node:fs'), path = require('node:path');
    const unused = path.join(process.cwd(), 'node_modules', 'unused');
    let reads = 0;
    for (const [object, method] of [[fs, 'readdir'], [fs, 'readdirSync'], [fs.promises, 'readdir']]) {
      const original = object[method];
      object[method] = function(candidate, ...args) {
        if (!path.relative(unused, String(candidate)).startsWith('..')) reads++;
        return original.call(this, candidate, ...args);
      };
    }
    if (process.argv[1]) require(process.argv[1]);
    require(process.argv[2]).nodeFileTrace(['entry.cjs'], { base: process.cwd(), processCwd: process.cwd() }).then(result => {
      console.log(JSON.stringify({ reads, files: [...result.fileList].map(file => file.replaceAll('\\', '/')).sort() }));
    }).catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const trace = (hook) => {
    const result = spawnSync(process.execPath, ['-e', probe, hook, tracer], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const plain = trace('');
  const pruned = trace(preload);
  assert.ok(plain.reads > 0, 'Without the pruned view nft walks every installed package');
  assert.equal(pruned.reads, 0);
  assert.deepEqual(pruned.files, plain.files);
  assert.ok(pruned.files.includes('plugins/first/assets/template.txt'));
  assert.ok(pruned.files.includes('node_modules/fonts/data/a.bin'));
});

for (const pattern of ['dynamic project-wide glob', 'direct workspace glob', 'host Codex runtime glob']) {
  test(`Next tracer prunes runtime data before traversing a ${pattern}`, (t) => {
    const tempRoot = path.resolve(tmpdir());
    const root = mkdtempSync(path.join(tempRoot, 'flujo-next-trace-test-'));
    t.after(() => {
      assert.equal(path.dirname(path.resolve(root)), tempRoot);
      assert.ok(path.basename(root).startsWith('flujo-next-trace-test-'));
      rmSync(root, { recursive: true, force: true });
    });
    function write(relative, content) {
      const target = path.join(root, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    write('workspaces/default/mcp-servers/private.json', '{"runtime":"private"}');
    write('shipped/mcp-servers/asset.json', '{"shipped":true}');
    write('workspaces-backup/mcp-servers/asset.json', '{"prefixCollision":true}');
    write('assets/template.txt', 'Required application asset');
    write('.codex/private/auth.json', '{"runtimeCredential":"fixture-only"}');
    write('dependency.cjs', 'module.exports = 42;');
    const directory = pattern.startsWith('host') ? "path.join(require('node:os').homedir(), '.codex')" : pattern.startsWith('dynamic')
      ? "path.join(process.cwd(), process.env.DYNAMIC_DIRECTORY, 'mcp-servers')"
      : "path.join(process.cwd(), 'workspaces', 'default', 'mcp-servers')";
    write('entry.cjs', `
      const fs = require('node:fs');
      const path = require('node:path');
      fs.readdirSync(${directory});
      fs.readFileSync(path.join(${directory}, process.env.DYNAMIC_FILE));
      fs.readFileSync(path.join(__dirname, 'assets', 'template.txt'));
      require('./dependency.cjs');
    `);
    const result = spawnSync(process.execPath, ['-e', child, preload, tracer], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.reads, 0, 'The tracer must not enumerate runtime data, even before final trace exclusions');
    assert.ok(report.files.includes('dependency.cjs'));
    assert.ok(report.files.includes('assets/template.txt'));
    assert.ok(!report.files.some(file => file.startsWith('workspaces/')));
    assert.ok(!report.files.some(file => file.startsWith('.codex/')));
    if (pattern.startsWith('dynamic')) {
      assert.ok(report.files.includes('shipped/mcp-servers/asset.json'));
      assert.ok(report.files.includes('workspaces-backup/mcp-servers/asset.json'));
    }
    assert.deepEqual(report.ordinarySync, ['default'], 'Application filesystem access remains unchanged');
    assert.deepEqual(report.ordinaryAsync, ['default']);
    assert.deepEqual(report.ordinaryCodex, ['private']);
  });
}
