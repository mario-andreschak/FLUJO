import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const rootManifest = readJson('package.json');
const manifests = [
  { dir: '.', manifest: rootManifest },
  ...rootManifest.workspaces.map((dir) => ({ dir, manifest: readJson(`${dir}/package.json`) })),
];
const TYPESCRIPT_7 = 'node_modules/typescript7/bin/tsc';
const SYSTEMS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];
const STARTS_A_COMPILER = /(?:^|[\s/_])tsc\d*(?:\.js)?(?:\s|$)/;

function lockedName(location, entry) {
  return entry.name ?? location.replace(/^.*node_modules\//, '');
}

function typescript7Command(dir) {
  return `node ${path.posix.join(path.posix.relative(dir, '.'), TYPESCRIPT_7)} `;
}

function compilerCommands(script) {
  return script.split(/&&|\|\||;/).map((part) => part.trim()).filter((part) => STARTS_A_COMPILER.test(part));
}

test('the check below spots every way a script can start a TypeScript compiler', () => {
  const typescript7 = `${typescript7Command('mcp-servers/bash')}-p tsconfig.json`;
  const typescript6 = [
    'tsc -p tsconfig.json',
    'npx tsc --noEmit',
    'tsc6 --noEmit',
    'node node_modules/typescript/bin/tsc --noEmit',
    'node node_modules/typescript/lib/tsc.js --noEmit',
    'node node_modules/typescript/lib/_tsc.js --noEmit',
  ];
  const script = ['node ../embed-shared.mjs bash', typescript7, ...typescript6, 'node scripts/check-types.mjs'].join(' && ');
  assert.deepEqual(compilerCommands(script), [typescript7, ...typescript6]);
});

test('every type check and MCP build runs TypeScript 7, not the tsc command TypeScript 6 brings along', () => {
  const runs = [];
  for (const { dir, manifest } of manifests) {
    const typescript7 = typescript7Command(dir);
    for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
      for (const command of compilerCommands(script)) {
        assert.ok(command.startsWith(typescript7),
          `"${name}" in ${dir}/package.json runs "${command}". On its own, tsc runs TypeScript 6: the TypeScript 6 package `
          + `that ESLint and Next need installs a tsc command too, and npm keeps that one. Run "${typescript7}..." instead.`);
        runs.push(`${dir} ${name}`);
      }
    }
  }
  const expected = ['. typecheck', ...rootManifest.workspaces.flatMap((dir) => [`${dir} build`, `${dir} typecheck`])];
  assert.deepEqual(expected.filter((run) => !runs.includes(run)), [],
    'npm run typecheck and each MCP server\'s build and typecheck must run TypeScript 7.');
});

test('the root and every MCP server ask for the same TypeScript 7', () => {
  const wanted = rootManifest.devDependencies.typescript7;
  for (const { dir, manifest } of manifests) {
    assert.equal(manifest.devDependencies?.typescript7, wanted,
      `${dir}/package.json asks for typescript7 ${manifest.devDependencies?.typescript7}, the root for ${wanted}. `
      + 'Dependabot skips npm: aliases, so update typescript7 by hand in package.json and every mcp-servers/*/package.json at once.');
  }
});

test('TypeScript 7 is installed and runs on this computer', () => {
  const version = execFileSync(process.execPath, [path.join(root, TYPESCRIPT_7), '--version'], { encoding: 'utf8' });
  assert.match(version, /^Version 7\./, 'typescript7 in package.json must point at TypeScript 7 (npm:typescript@7.x).');
});

test('ESLint, Next\'s build check, editors and the scripts that read code still get the whole TypeScript 6 package', () => {
  assert.match(require('typescript').version, /^6\./,
    'Keep the typescript package on TypeScript 6: typescript-eslint, Next\'s build check '
    + 'and the scripts and tests that parse code call its API, and TypeScript 7 has none. A newer compiler goes into typescript7.');
  const { name } = readJson('package-lock.json').packages['node_modules/typescript'];
  assert.equal(name, undefined,
    `node_modules/typescript installs ${name}. Point typescript in package.json at the typescript package itself, not at `
    + 'another package under its name: editors start node_modules/typescript/lib/tsserver.js, and Next and typescript-eslint '
    + 'read the version in node_modules/typescript/package.json.');
});

test('npm installs one TypeScript 6 and one TypeScript 7, with the TypeScript 7 compiler for every system', () => {
  const { packages } = readJson('package-lock.json');
  const copies = Object.entries(packages)
    .filter(([location, entry]) => location.includes('node_modules/') && lockedName(location, entry) === 'typescript')
    .map(([location, entry]) => ({ location, version: entry.version }));
  assert.deepEqual(copies.map(({ version }) => semver.major(version)).sort(), [6, 7],
    `package-lock.json installs these TypeScript copies: ${copies.map(({ location, version }) => `${location} ${version}`).join(', ')}. `
    + 'Keep one TypeScript 6 (the typescript package) and one TypeScript 7 (typescript7): every workspace uses the root\'s '
    + 'typescript7 version and has no typescript of its own.');
  const { version } = packages['node_modules/typescript7'];
  for (const system of SYSTEMS) {
    assert.equal(packages[`node_modules/@typescript/typescript-${system}`]?.version, version,
      `package-lock.json has no TypeScript ${version} compiler for ${system}, so npm ci there installs no type checker. `
      + 'Re-create the lock file with npx --yes npm@11.21.0 install, which keeps the packages for every system.');
  }
});
