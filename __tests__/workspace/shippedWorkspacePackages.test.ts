import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getRuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createWorkspace, getWorkspaceDir, renameWorkspace, runWithWorkspace } from '@/utils/workspace';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { ensureShippedWorkspacePackages, shippedWorkspacePackagePortableRuntimeDigest, shippedWorkspacePackageRuntimeDigest } from '@/backend/services/mcp/shippedWorkspacePackages';
import { attachShippedWorkspaceReadiness, resolveStdioLaunch } from '@/backend/services/mcp/connection';
import { replaceServerConfigs } from '@/backend/services/mcp/config';
import { previewBundledHostConsent, approveBundledHostConsent } from '@/backend/services/security/bundledMcpConsent';
import { installBundledFixtureOwner } from '../mcp/fixtures/bundledFixtureOwner';

const execute = promisify(execFile);

describe('workspace copies of shipped application packages', () => {
  let fixture: string;
  let application: string;
  let previousApp: string | undefined;
  let previousData: string | undefined;
  const write = async (relative: string, value: string) => {
    const file = path.join(application, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, value);
  };
  const copied = (workspace: string, file: string) => path.join(getWorkspaceDir(workspace), 'mcp-servers', file);

  beforeEach(async () => {
    previousApp = process.env.FLUJO_APP_ROOT;
    previousData = process.env.FLUJO_DATA_DIR;
    fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-template-test-'));
    application = path.join(fixture, 'application');
    process.env.FLUJO_APP_ROOT = application;
    process.env.FLUJO_DATA_DIR = path.join(fixture, 'external-data');
    await write('node_modules/fixture-dependency/package.json', JSON.stringify({
      name: 'fixture-dependency', type: 'module', exports: './index.js',
    }));
    await write('node_modules/fixture-dependency/index.js', 'export const value = "external dependency works";');
    for (const descriptor of SHIPPED_MCP_SERVERS) {
      const prefix = `mcp-servers/${descriptor.packageDirectory}`;
      await write(`${prefix}/package.json`, JSON.stringify({ name: descriptor.packageId, type: 'module', dependencies: { 'fixture-dependency': '1.0.0' } }));
      await write(`${prefix}/src/index.ts`, 'original source');
      await write(`${prefix}/dist/index.js`, 'export { value } from "fixture-dependency";');
      await write(`${prefix}/userdata/keep-private.txt`, 'runtime data');
    }
    await write('mcp-servers/shared/package.json', '{"name":"@flujo-ai/mcp-shared","type":"module"}');
    await write('mcp-servers/shared/src/index.ts', 'shared source');
    await write('mcp-servers/embed-shared.mjs', '// build helper');
  });

  afterEach(async () => {
    if (previousApp === undefined) delete process.env.FLUJO_APP_ROOT;
    else process.env.FLUJO_APP_ROOT = previousApp;
    if (previousData === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousData;
    await fs.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('creates independent package sources for each workspace without moving templates or runtime data', async () => {
    await createWorkspace('alpha');
    await createWorkspace('beta');
    await fs.writeFile(copied('alpha', 'bash/src/index.ts'), 'workspace edit');

    await expect(fs.readFile(path.join(application, 'mcp-servers/bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
    await expect(fs.readFile(copied('beta', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
    await expect(fs.readFile(copied('alpha', 'bash/src/index.ts'), 'utf8')).resolves.toBe('workspace edit');
    await expect(fs.stat(copied('alpha', 'bash/userdata'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(copied('alpha', 'shared/src/index.ts'), 'utf8')).resolves.toBe('shared source');
    await expect(fs.readFile(copied('alpha', 'embed-shared.mjs'), 'utf8')).resolves.toBe('// build helper');
    expect(await fs.realpath(copied('alpha', 'bash/node_modules'))).toBe(await fs.realpath(path.join(application, 'node_modules')));
  });

  it('resolves ESM dependencies for a copy outside the application tree without an install', async () => {
    await createWorkspace('external');
    const entry = pathToFileURL(copied('external', 'filesystem/dist/index.js')).href;
    const result = await execute(process.execPath, ['--input-type=module', '-e',
      `const loaded = await import(${JSON.stringify(entry)}); process.stdout.write(loaded.value);`],
    { cwd: getWorkspaceDir('external'), timeout: 5_000 });
    expect(result.stdout).toBe('external dependency works');
  });

  it.each([false, true])('resolves npm-hoisted dependencies with nested overrides: %s', async mixed => {
    const hoistedRoot = path.join(fixture, 'node_modules');
    await fs.rename(path.join(application, 'node_modules'), hoistedRoot);
    const installedApplication = path.join(hoistedRoot, 'flujo-ai');
    await fs.rename(application, installedApplication);
    application = installedApplication;
    process.env.FLUJO_APP_ROOT = application;
    if (mixed) {
      await write('node_modules/nested-dependency/package.json', '{"name":"nested-dependency","type":"module","exports":"./index.js"}');
      await write('node_modules/nested-dependency/index.js', 'export const nested = "nested works";');
      await write('mcp-servers/filesystem/package.json', JSON.stringify({
        name: SHIPPED_MCP_SERVERS[1].packageId, type: 'module',
        dependencies: { 'fixture-dependency': '1.0.0', 'nested-dependency': '1.0.0' },
      }));
      await write('mcp-servers/filesystem/dist/index.js', 'import { value } from "fixture-dependency"; import { nested } from "nested-dependency"; export const result = value + ";" + nested;');
    }
    await createWorkspace('hoisted');
    const entry = pathToFileURL(copied('hoisted', 'filesystem/dist/index.js')).href;
    const result = await execute(process.execPath, ['--input-type=module', '-e',
      `const loaded = await import(${JSON.stringify(entry)}); process.stdout.write(loaded.result ?? loaded.value);`],
    { cwd: getWorkspaceDir('hoisted'), timeout: 5_000 });
    expect(result.stdout).toBe(mixed ? 'external dependency works;nested works' : 'external dependency works');
  });

  it('executes dependency resolution after Next webpack production compilation without newer Node builtin APIs', async () => {
    // Compile the actual helper, substituting only the descriptor module so this
    // exercises production transformation without loading application services.
    const result = await execute(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs/promises';
      import path from 'node:path';
      import { createRequire } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const require = createRequire(path.join(process.cwd(), 'package.json'));
      const ts = require('typescript');
      const { webpack } = require('next/dist/compiled/webpack/webpack');
      const fixture = ${JSON.stringify(fixture)};
      const source = await fs.readFile(path.join(process.cwd(), 'src/backend/services/mcp/shippedWorkspacePackages.ts'), 'utf8');
      const compiled = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
      } }).outputText;
      await fs.writeFile(path.join(fixture, 'helper.mjs'), compiled);
      const graphSource = await fs.readFile(path.join(process.cwd(), 'src/backend/services/security/bundledMcpDependencyGraph.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'bundledMcpDependencyGraph.mjs'), ts.transpileModule(graphSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const stampSource = await fs.readFile(path.join(process.cwd(), 'src/backend/services/security/stampedInspection.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'stampedInspection.mjs'), ts.transpileModule(stampSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const youngSource = await fs.readFile(path.join(process.cwd(), 'src/utils/youngFile.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'youngFile.mjs'), ts.transpileModule(youngSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const diagnosticSource = await fs.readFile(path.join(process.cwd(), 'src/backend/services/security/bundledConsentDiagnostic.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'bundledConsentDiagnostic.mjs'), ts.transpileModule(diagnosticSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const settingSource = await fs.readFile(path.join(process.cwd(), 'src/shared/testSetting.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'testSetting.mjs'), ts.transpileModule(settingSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const retrySource = await fs.readFile(path.join(process.cwd(), 'src/utils/transientFileRetry.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'transientFileRetry.mjs'), ts.transpileModule(retrySource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const realpathSource = await fs.readFile(path.join(process.cwd(), 'src/utils/realpath.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'realpath.mjs'), ts.transpileModule(realpathSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      const orderSource = await fs.readFile(path.join(process.cwd(), 'src/utils/oneAfterTheOther.ts'), 'utf8');
      await fs.writeFile(path.join(fixture, 'oneAfterTheOther.mjs'), ts.transpileModule(orderSource, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText);
      await fs.writeFile(path.join(fixture, 'logger.mjs'),
        'export function createLogger() { const quiet = () => {}; return { debug: quiet, info: quiet, warn: quiet, error: quiet }; }');
      await fs.writeFile(path.join(fixture, 'runtimeLock.mjs'),
        'export const getRuntimeProcessIdentity = async () => ({ pid: process.pid }); export const isRuntimeProcessIdentityAlive = async () => true;');
      await fs.writeFile(path.join(fixture, 'shippedServers.mjs'),
        'export const SHIPPED_MCP_SERVERS = ' + ${JSON.stringify(JSON.stringify(SHIPPED_MCP_SERVERS))} + '; export function shippedMcpAppRoot(){ return process.env.FLUJO_APP_ROOT; }');
      const compiler = webpack({ mode: 'production', target: 'node', optimization: { minimize: false },
        entry: path.join(fixture, 'helper.mjs'), resolve: { extensions: ['.mjs', '.js'], fullySpecified: false,
          alias: { '../security/bundledMcpDependencyGraph': path.join(fixture, 'bundledMcpDependencyGraph.mjs'),
            '../security/bundledConsentDiagnostic': path.join(fixture, 'bundledConsentDiagnostic.mjs'),
            '@/shared/testSetting': path.join(fixture, 'testSetting.mjs'),
            '@/backend/services/enduringAgents/runtimeLock': path.join(fixture, 'runtimeLock.mjs'),
            '@/utils/logger': path.join(fixture, 'logger.mjs'),
            '@/utils/oneAfterTheOther': path.join(fixture, 'oneAfterTheOther.mjs'),
            '@/utils/realpath': path.join(fixture, 'realpath.mjs'),
            '@/utils/youngFile': path.join(fixture, 'youngFile.mjs'),
            '../../../utils/realpath': path.join(fixture, 'realpath.mjs'),
            '@/utils/transientFileRetry': path.join(fixture, 'transientFileRetry.mjs') } },
        module: { rules: [{ test: /\\.mjs$/, type: 'javascript/auto', parser: { createRequire: true }, resolve: { fullySpecified: false } }] },
        output: { path: path.join(fixture, 'bundle'), filename: 'helper.cjs', library: { type: 'commonjs2' } },
      });
      const stats = await new Promise((resolve, reject) => compiler.run((error, stats) => error ? reject(error) : resolve(stats)));
      await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
      const info = stats.toJson({ all: false, errors: true, warnings: true });
      const evidence = { warnings: info.warnings.map(item => item.message), errors: info.errors.map(item => item.message), values: [] };
      try {
        const helper = require(path.join(fixture, 'bundle/helper.cjs'));
        // Node 22.0 meets the app's engine constraint but lacks getBuiltinModule.
        // Prove that compiled execution does not depend on that later addition.
        process.getBuiltinModule = undefined;
        const workspace = path.join(fixture, 'compiled-workspace');
        await fs.mkdir(workspace);
        await helper.ensureShippedWorkspacePackages(workspace, ${JSON.stringify(application)}, ['filesystem']);
        const loaded = await import(pathToFileURL(path.join(workspace, 'mcp-servers/filesystem/dist/index.js')).href);
        evidence.values.push(loaded.value);
      } catch (error) { evidence.runtimeError = String(error); }
      process.stdout.write(JSON.stringify(evidence));
    `], { cwd: process.cwd(), timeout: 30_000, maxBuffer: 1024 * 1024 });
    const evidence = JSON.parse(result.stdout);
    // Compile errors first: a module the helper newly imports must be added to the fixture above.
    expect(evidence.errors).toEqual([]);
    expect(evidence.warnings).toEqual([]);
    expect(evidence.runtimeError).toBeUndefined();
    expect(evidence.values).toEqual(['external dependency works']);
  }, 35_000);

  it('preserves existing edits across repeated startup and application updates; future copies use the new template', async () => {
    await release('3.48.0');
    await createWorkspace('edited');
    await fs.writeFile(copied('edited', 'bash/src/index.ts'), 'my edit');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    await ensureShippedWorkspacePackages(getWorkspaceDir('edited'));
    await ensureShippedWorkspacePackages(getWorkspaceDir('edited'));
    await createWorkspace('new-version');

    await expect(fs.readFile(copied('edited', 'bash/src/index.ts'), 'utf8')).resolves.toBe('my edit');
    await expect(fs.readFile(copied('new-version', 'bash/src/index.ts'), 'utf8')).resolves.toBe('new application version');
  });

  const release = (version: string) => write('package.json', JSON.stringify({ name: 'flujo-ai', version }));
  const leftovers = async (workspace: string) => (await fs.readdir(path.join(getWorkspaceDir(workspace), 'mcp-servers')))
    .filter(name => name.startsWith('.flujo-'));
  const failMove = (matches: (from: string, to: string) => boolean) => {
    const rename = fs.rename;
    return jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (matches(String(from), String(to))) throw Object.assign(new Error('stopped'), { code: 'EIO' });
      return rename(from, to);
    });
  };

  it('brings a copy nobody edited up to date with a newer installation and keeps files added next to it', async () => {
    await release('3.48.0');
    await createWorkspace('older');
    await fs.writeFile(copied('older', 'bash/notes.txt'), 'my notes');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    await write('mcp-servers/bash/dist/index.js', 'export const value = "new build";');
    await ensureShippedWorkspacePackages(getWorkspaceDir('older'));

    await expect(fs.readFile(copied('older', 'bash/src/index.ts'), 'utf8')).resolves.toBe('new application version');
    await expect(fs.readFile(copied('older', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export const value = "new build";');
    await expect(fs.readFile(copied('older', 'bash/notes.txt'), 'utf8')).resolves.toBe('my notes');
    expect(await fs.realpath(copied('older', 'bash/node_modules'))).toBe(await fs.realpath(path.join(application, 'node_modules')));
    // The new provenance describes the new code, so a later hand edit is still noticed.
    await fs.rm(copied('older', 'bash/notes.txt'));
    await expect(shippedWorkspacePackageRuntimeDigest(copied('older', 'bash'))).resolves.toMatch(/^[0-9a-f]{64}$/);
    expect(await leftovers('older')).toEqual([]);
  });

  it('updates a copy an older FLUJO made before copies recorded their version', async () => {
    await createWorkspace('unversioned');
    const marker = copied('unversioned', 'bash/.flujo-template.json');
    const { appVersion: _dropped, ...older } = JSON.parse(await fs.readFile(marker, 'utf8'));
    await fs.writeFile(marker, JSON.stringify(older));
    await release('3.49.0');
    await write('mcp-servers/bash/dist/index.js', 'export const value = "new build";');
    await ensureShippedWorkspacePackages(getWorkspaceDir('unversioned'));
    await expect(fs.readFile(copied('unversioned', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export const value = "new build";');
  });

  it('never swaps a copy between installations of the same or an older version that share the data folder', async () => {
    await release('3.50.0');
    await createWorkspace('shared-newer');
    const older = path.join(fixture, 'older-installation');
    await fs.cp(application, older, { recursive: true });
    await fs.writeFile(path.join(older, 'package.json'), JSON.stringify({ name: 'flujo-ai', version: '3.50.0-beta.2' }));
    await fs.writeFile(path.join(older, 'mcp-servers/bash/src/index.ts'), 'pre-release version');
    await ensureShippedWorkspacePackages(getWorkspaceDir('shared-newer'), older, ['bash']);
    await write('mcp-servers/bash/src/index.ts', 'same version, other build');
    await ensureShippedWorkspacePackages(getWorkspaceDir('shared-newer'));
    await expect(fs.readFile(copied('shared-newer', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('follows the installation that made the copy back to an older version', async () => {
    await release('3.50.0');
    await createWorkspace('rolled-back');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'rolled back version');
    await ensureShippedWorkspacePackages(getWorkspaceDir('rolled-back'));
    await expect(fs.readFile(copied('rolled-back', 'bash/src/index.ts'), 'utf8')).resolves.toBe('rolled back version');
  });

  it('keeps an update record it cannot trust, and the files next to it, instead of guessing', async () => {
    await createWorkspace('foreign-record');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    const parent = path.join(getWorkspaceDir('foreign-record'), 'mcp-servers');
    const record = path.join(parent, '.flujo-journal-bash.json');
    await fs.writeFile(record, JSON.stringify({ previous: path.join(fixture, 'elsewhere'), stage: 'x', oldAssets: [], newAssetSha256: 'x' }));
    await ensureShippedWorkspacePackages(getWorkspaceDir('foreign-record'));
    await expect(fs.readFile(record, 'utf8')).resolves.toContain('elsewhere');
    await expect(fs.readFile(copied('foreign-record', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('takes over an update lock whose process is gone, also when this one has its number', async () => {
    await createWorkspace('stale-lock');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    const lock = path.join(getWorkspaceDir('stale-lock'), 'mcp-servers', '.flujo-lock-bash');
    await fs.mkdir(lock);
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    await ensureShippedWorkspacePackages(getWorkspaceDir('stale-lock'));
    await expect(fs.readFile(copied('stale-lock', 'bash/src/index.ts'), 'utf8')).resolves.toBe('new application version');
    await expect(fs.stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('takes over a lock nobody refreshed, even while its process number is in use again', async () => {
    await createWorkspace('reused-pid');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    const lock = path.join(getWorkspaceDir('reused-pid'), 'mcp-servers', '.flujo-lock-bash');
    await fs.mkdir(lock);
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() - 60_000 }));
    const started = Date.now();
    await ensureShippedWorkspacePackages(getWorkspaceDir('reused-pid'));
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(fs.readFile(copied('reused-pid', 'bash/src/index.ts'), 'utf8')).resolves.toBe('new application version');
    await expect(fs.stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('waits for a lock its holder keeps fresh, then updates', async () => {
    await createWorkspace('fresh-lock');
    await release('3.49.0');
    await write('mcp-servers/bash/src/index.ts', 'new application version');
    const lock = path.join(getWorkspaceDir('fresh-lock'), 'mcp-servers', '.flujo-lock-bash');
    await fs.mkdir(lock);
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ ...await getRuntimeProcessIdentity(), at: Date.now(), id: 'other' }));
    let released = false;
    const release1s = setTimeout(() => { released = true; void fs.rm(lock, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }, 1_000);
    try {
      await ensureShippedWorkspacePackages(getWorkspaceDir('fresh-lock'));
    } finally {
      clearTimeout(release1s);
    }
    expect(released).toBe(true);
    await expect(fs.readFile(copied('fresh-lock', 'bash/src/index.ts'), 'utf8')).resolves.toBe('new application version');
  });

  it('starts at once when the lock folder cannot be made at all', async () => {
    await createWorkspace('read-only');
    await release('3.49.0');
    const mkdir = fs.mkdir;
    const denied = jest.spyOn(fs, 'mkdir').mockImplementation(async (target, options) => {
      if (String(target).endsWith('.flujo-lock-bash')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return mkdir(target, options);
    });
    try {
      const started = Date.now();
      await ensureShippedWorkspacePackages(getWorkspaceDir('read-only'), application, ['bash']);
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      denied.mockRestore();
    }
    await expect(fs.readFile(copied('read-only', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('uses its own dependencies when the newer FLUJO that updated the copy lost its own', async () => {
    await release('3.49.0');
    await createWorkspace('newer-broken');
    const newer = path.join(fixture, 'newer-installation');
    await fs.cp(application, newer, { recursive: true });
    await fs.writeFile(path.join(newer, 'package.json'), JSON.stringify({ name: 'flujo-ai', version: '3.50.0' }));
    await fs.writeFile(path.join(newer, 'mcp-servers/bash/dist/index.js'), 'export const value = "newer build";');
    await ensureShippedWorkspacePackages(getWorkspaceDir('newer-broken'), newer, ['bash']);
    await fs.rm(path.join(newer, 'node_modules'), { recursive: true, maxRetries: 10, retryDelay: 100 });

    await ensureShippedWorkspacePackages(getWorkspaceDir('newer-broken'), application, ['bash']);
    expect(await fs.realpath(copied('newer-broken', 'bash/node_modules'))).toBe(await fs.realpath(path.join(application, 'node_modules')));
  });

  it('runs a copy a newer FLUJO updated with that FLUJO’s dependencies when an older one starts it', async () => {
    await release('3.49.0');
    await createWorkspace('newer-code');
    const newer = path.join(fixture, 'newer-installation');
    await fs.cp(application, newer, { recursive: true });
    await fs.writeFile(path.join(newer, 'package.json'), JSON.stringify({ name: 'flujo-ai', version: '3.50.0' }));
    await fs.writeFile(path.join(newer, 'mcp-servers/bash/dist/index.js'), 'export const value = "newer build";');
    const links = copied('newer-code', 'bash/node_modules');

    await ensureShippedWorkspacePackages(getWorkspaceDir('newer-code'), newer, ['bash']);
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(newer, 'node_modules')));
    await ensureShippedWorkspacePackages(getWorkspaceDir('newer-code'), application, ['bash']);
    await expect(fs.readFile(copied('newer-code', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export const value = "newer build";');
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(newer, 'node_modules')));

    // Once the newer installation is gone, the older one takes the copy back with its own dependencies.
    await fs.rm(newer, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await ensureShippedWorkspacePackages(getWorkspaceDir('newer-code'), application, ['bash']);
    await expect(fs.readFile(copied('newer-code', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export { value } from "fixture-dependency";');
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(application, 'node_modules')));
  });

  it('lets two servers starting together update the shared copy once', async () => {
    await createWorkspace('together');
    await release('3.49.0');
    await write('mcp-servers/shared/src/index.ts', 'new shared source');
    await Promise.all([
      ensureShippedWorkspacePackages(getWorkspaceDir('together'), application, ['bash']),
      ensureShippedWorkspacePackages(getWorkspaceDir('together'), application, ['filesystem']),
    ]);
    await expect(fs.readFile(copied('together', 'shared/src/index.ts'), 'utf8')).resolves.toBe('new shared source');
    await expect(fs.readFile(copied('together', 'shared/package.json'), 'utf8')).resolves.toContain('@flujo-ai/mcp-shared');
    expect(await leftovers('together')).toEqual([]);
  });

  it('puts the old files back when an update cannot finish and tries again at the next start', async () => {
    await createWorkspace('busy');
    await release('3.49.0');
    await write('mcp-servers/bash/dist/index.js', 'export const value = "new build";');
    const spy = failMove((from, to) => from.includes('.flujo-update-') && to.endsWith(path.join('bash', 'dist')));
    try {
      await ensureShippedWorkspacePackages(getWorkspaceDir('busy'));
    } finally {
      spy.mockRestore();
    }
    await expect(fs.readFile(copied('busy', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export { value } from "fixture-dependency";');
    await expect(fs.readFile(copied('busy', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
    expect(await leftovers('busy')).toEqual([]);

    await ensureShippedWorkspacePackages(getWorkspaceDir('busy'));
    await expect(fs.readFile(copied('busy', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export const value = "new build";');
  });

  it('heals an update that stopped half way at the next start instead of calling the copy edited', async () => {
    await createWorkspace('stopped');
    await release('3.49.0');
    await write('mcp-servers/bash/dist/index.js', 'export const value = "new build";');
    // The move of the new build fails, and so does putting the old build back: a crash in between.
    const spy = failMove((from, to) => (from.includes('.flujo-update-') && to.endsWith(path.join('bash', 'dist')))
      || (from.includes('.flujo-previous-') && from.endsWith('dist')));
    try {
      await ensureShippedWorkspacePackages(getWorkspaceDir('stopped')).catch(() => undefined);
    } finally {
      spy.mockRestore();
    }
    await expect(fs.stat(copied('stopped', 'bash/dist/index.js'))).rejects.toMatchObject({ code: 'ENOENT' });

    await ensureShippedWorkspacePackages(getWorkspaceDir('stopped'));
    await expect(fs.readFile(copied('stopped', 'bash/dist/index.js'), 'utf8')).resolves.toBe('export const value = "new build";');
    expect(await leftovers('stopped')).toEqual([]);
  });

  it('clones distributed artifacts when a packaged application has no source tree or shared build helper', async () => {
    for (const descriptor of SHIPPED_MCP_SERVERS) {
      await fs.rm(path.join(application, 'mcp-servers', descriptor.packageDirectory, 'src'), { recursive: true, maxRetries: 10, retryDelay: 100 });
    }
    await fs.rm(path.join(application, 'mcp-servers/shared'), { recursive: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(path.join(application, 'mcp-servers/embed-shared.mjs'));
    await createWorkspace('packaged');
    await expect(fs.readFile(copied('packaged', 'bash/dist/index.js'), 'utf8')).resolves.toContain('fixture-dependency');
    await expect(fs.stat(copied('packaged', 'bash/src'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a linked source tree and rolls back only the newly-created workspace', async () => {
    const source = path.join(application, 'mcp-servers/bash/src');
    await fs.rm(source, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await fs.symlink(path.join(application, 'mcp-servers/filesystem/src'), source,
      process.platform === 'win32' ? 'junction' : 'dir');
    await expect(createWorkspace('unsafe')).rejects.toThrow('must not contain links');
    await expect(fs.stat(getWorkspaceDir('unsafe'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(path.join(application, 'mcp-servers/filesystem/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('refuses to replace an existing workspace package junction', async () => {
    await createWorkspace('original');
    const target = getWorkspaceDir('collision');
    await fs.mkdir(path.join(target, 'mcp-servers'), { recursive: true });
    await fs.symlink(copied('original', 'bash'), path.join(target, 'mcp-servers/bash'),
      process.platform === 'win32' ? 'junction' : 'dir');
    await expect(ensureShippedWorkspacePackages(target)).rejects.toThrow('must not be a symlink or junction');
    await expect(fs.readFile(copied('original', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('keeps launch and data paths of a workspace that was renamed', async () => {
    await createWorkspace('before-rename');
    const config = runWithWorkspace('before-rename', () => createShippedServerConfig(SHIPPED_MCP_SERVERS[1]));
    await renameWorkspace('before-rename', 'after-rename');
    await runWithWorkspace('before-rename', async () => {
      const owner = installBundledFixtureOwner();
      try {
        await expect(resolveStdioLaunch(config)).rejects.toThrow('explicit owner consent');
        expect((await replaceServerConfigs(new Map([[config.name, config]]))).success).toBe(true);
        const preview = await previewBundledHostConsent(config.name, { runtimeHome: 'host' });
        const approved = await approveBundledHostConsent(owner.request(config.name), config.name, {
          runtimeHome: 'host', reviewedDigest: preview.policyDigest, expiresAt: owner.expiresAt,
        });
        const launch = await resolveStdioLaunch(approved.config);
        expect(launch.cwd).toBe(copied('before-rename', 'filesystem'));
        expect(launch.env.FLUJO_DATA_DIR).toBe(getWorkspaceDir('before-rename'));
        await expect(fs.stat(path.resolve(launch.cwd, launch.args[0]))).resolves.toBeDefined();
      } finally { owner.restore(); }
    });
  });

  it('accepts an application-root alias but does not copy its runtime data', async () => {
    const alias = path.join(fixture, 'app-alias');
    await fs.symlink(application, alias, process.platform === 'win32' ? 'junction' : 'dir');
    process.env.FLUJO_APP_ROOT = alias;
    await createWorkspace('aliased');
    await expect(fs.readFile(copied('aliased', 'bash/src/index.ts'), 'utf8')).resolves.toBe('original source');
  });

  it('repairs missing dependencies without overwriting edits and rejects an unrelated package', async () => {
    await createWorkspace('existing');
    await fs.rm(copied('existing', 'bash/node_modules'), { recursive: true, maxRetries: 10, retryDelay: 100 });
    await fs.writeFile(copied('existing', 'bash/src/index.ts'), 'preserved');
    await ensureShippedWorkspacePackages(getWorkspaceDir('existing'), application, ['bash']);
    expect(await fs.realpath(copied('existing', 'bash/node_modules'))).toBe(await fs.realpath(path.join(application, 'node_modules')));
    await expect(fs.readFile(copied('existing', 'bash/src/index.ts'), 'utf8')).resolves.toBe('preserved');
    await fs.writeFile(copied('existing', 'bash/package.json'), '{"name":"user-owned"}');
    await expect(ensureShippedWorkspacePackages(getWorkspaceDir('existing'), application, ['bash'])).rejects.toThrow('different package');
    await expect(fs.readFile(copied('existing', 'bash/package.json'), 'utf8')).resolves.toBe('{"name":"user-owned"}');
  });

  it('follows the installation that opens the data, without touching edits or the other installation', async () => {
    await createWorkspace('shared-data');
    await fs.writeFile(copied('shared-data', 'bash/src/index.ts'), 'my edit');
    const links = copied('shared-data', 'bash/node_modules');
    const other = path.join(fixture, 'other-installation');
    await fs.cp(application, other, { recursive: true });

    await ensureShippedWorkspacePackages(getWorkspaceDir('shared-data'), other, ['bash']);
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(other, 'node_modules')));
    await expect(fs.readFile(copied('shared-data', 'bash/src/index.ts'), 'utf8')).resolves.toBe('my edit');
    await expect(fs.readFile(path.join(application, 'node_modules/fixture-dependency/index.js'), 'utf8')).resolves.toContain('works');

    // The installation the link points at can also be gone, as after a clean or a move.
    await fs.rm(other, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await ensureShippedWorkspacePackages(getWorkspaceDir('shared-data'), application, ['bash']);
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(application, 'node_modules')));
  });

  it('rebuilds a directory of dependency links for another installation', async () => {
    await write('mcp-servers/filesystem/node_modules/nested-dependency/package.json', '{"name":"nested-dependency"}');
    await write('mcp-servers/filesystem/package.json', JSON.stringify({
      name: SHIPPED_MCP_SERVERS[1].packageId, type: 'module',
      dependencies: { 'fixture-dependency': '1.0.0', 'nested-dependency': '1.0.0' },
    }));
    await createWorkspace('shared-links');
    const links = copied('shared-links', 'filesystem/node_modules');
    const other = path.join(fixture, 'other-installation');
    await fs.cp(application, other, { recursive: true });

    await ensureShippedWorkspacePackages(getWorkspaceDir('shared-links'), other, ['filesystem']);
    expect(await fs.realpath(path.join(links, 'fixture-dependency'))).toBe(await fs.realpath(path.join(other, 'node_modules/fixture-dependency')));
    await expect(fs.readFile(path.join(application, 'node_modules/fixture-dependency/index.js'), 'utf8')).resolves.toContain('works');
  });

  it('leaves a dependency link alone in a package FLUJO did not copy', async () => {
    await createWorkspace('own-link');
    const links = copied('own-link', 'bash/node_modules');
    await fs.rm(copied('own-link', 'bash/.flujo-template.json'));
    const other = path.join(fixture, 'other-installation');
    await fs.cp(application, other, { recursive: true });

    await expect(ensureShippedWorkspacePackages(getWorkspaceDir('own-link'), other, ['bash'])).rejects.toThrow('link is invalid');
    expect(await fs.realpath(links)).toBe(await fs.realpath(path.join(application, 'node_modules')));
  });

  it('rejects an unbuilt template and a partial existing copy rather than publishing either as ready', async () => {
    await fs.rm(path.join(application, 'mcp-servers/bash/dist/index.js'));
    await expect(createWorkspace('unbuilt')).rejects.toThrow('not built');
    await write('mcp-servers/bash/dist/index.js', 'export {};');
    await createWorkspace('partial');
    await fs.rm(copied('partial', 'bash/dist/index.js'));
    await expect(ensureShippedWorkspacePackages(getWorkspaceDir('partial'), application, ['bash'])).rejects.toThrow('not built');
    await expect(fs.stat(copied('partial', 'bash/dist/index.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('a package whose whole dist folder is missing', () => {
    const failureOf = (pending: Promise<unknown>) => pending.then(() => new Error('expected a failure'), (error: Error) => error);
    const removeDist = (root: string) => fs.rm(path.join(root, 'dist'), { recursive: true, maxRetries: 10, retryDelay: 100 });

    it('names the package and "npm run build:mcp" in a source checkout that was never built', async () => {
      await removeDist(path.join(application, 'mcp-servers/bash'));
      const { message } = await failureOf(createWorkspace('fresh-clone'));
      expect(message).toContain('Shipped package is not built: bash.');
      expect(message).toContain(`Run "npm run build:mcp" once in ${await fs.realpath(application)}`);
      expect(message).not.toContain('ENOENT');
      await expect(fs.stat(getWorkspaceDir('fresh-clone'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('asks a packaged installation without sources to be reinstalled', async () => {
      await fs.rm(path.join(application, 'mcp-servers/bash/src'), { recursive: true, maxRetries: 10, retryDelay: 100 });
      await removeDist(path.join(application, 'mcp-servers/bash'));
      const { message } = await failureOf(createWorkspace('broken-install'));
      expect(message).toContain('Shipped package is not built: bash.');
      expect(message).toContain('Reinstall or update FLUJO');
      expect(message).not.toContain('build:mcp');
    });

    it('tells the owner of a workspace copy how to rebuild it, without replacing the copy', async () => {
      await createWorkspace('owned');
      await fs.writeFile(copied('owned', 'bash/src/index.ts'), 'owner edit');
      await removeDist(copied('owned', 'bash'));
      const { message } = await failureOf(ensureShippedWorkspacePackages(getWorkspaceDir('owned'), application, ['bash']));
      expect(message).toContain('Shipped package is not built: bash.');
      expect(message).toContain(`Run "npm run build" in ${copied('owned', 'bash')}`);
      expect(message).not.toContain('ENOENT');
      await expect(fs.readFile(copied('owned', 'bash/src/index.ts'), 'utf8')).resolves.toBe('owner edit');
    });

    it('still refuses a linked dist folder', async () => {
      await removeDist(path.join(application, 'mcp-servers/bash'));
      await fs.symlink(path.join(application, 'mcp-servers/filesystem/dist'), path.join(application, 'mcp-servers/bash/dist'),
        process.platform === 'win32' ? 'junction' : 'dir');
      await expect(createWorkspace('linked-dist')).rejects.toThrow('must not be a symlink or junction');
    });
  });

  it('records provenance and refuses a snapshot recipe after source code changes', async () => {
    await createWorkspace('snapshot');
    const root = copied('snapshot', 'bash');
    await expect(shippedWorkspacePackageRuntimeDigest(root)).resolves.toMatch(/^[a-f0-9]{64}$/);
    await fs.writeFile(path.join(root, 'src/index.ts'), 'local customization');
    await expect(shippedWorkspacePackageRuntimeDigest(root)).rejects.toThrow('local changes');
  });

  it('matches shipped text across checkout newlines but still rejects changed runtime code', async () => {
    const runtime = 'mcp-servers/bash/dist/index.js';
    await write(runtime, 'export const first = 1;\nexport const second = 2;\n');
    await createWorkspace('lf-runtime');
    await write(runtime, 'export const first = 1;\r\nexport const second = 2;\r\n');
    await createWorkspace('crlf-runtime');
    const lf = copied('lf-runtime', 'bash');
    const crlf = copied('crlf-runtime', 'bash');
    expect(await shippedWorkspacePackageRuntimeDigest(lf)).not.toBe(await shippedWorkspacePackageRuntimeDigest(crlf));
    expect(await shippedWorkspacePackagePortableRuntimeDigest(lf)).toBe(await shippedWorkspacePackagePortableRuntimeDigest(crlf));
    await write(runtime, 'export const first = 1;\r\nexport const second = 3;\r\n');
    await createWorkspace('changed-runtime');
    expect(await shippedWorkspacePackagePortableRuntimeDigest(copied('changed-runtime', 'bash')))
      .not.toBe(await shippedWorkspacePackagePortableRuntimeDigest(lf));
  });

  it('matches a packed Source without a test script to the Worker image runtime', async () => {
    const script = 'mcp-servers/browser/scripts/install-browser.test.mjs';
    await write('mcp-servers/browser/scripts/install-browser.mjs', 'export const install = true;\n');
    await write(script, 'throw new Error("test only");\n');
    await createWorkspace('image-runtime');
    await fs.rm(path.join(application, script));
    await createWorkspace('packed-runtime');
    const image = copied('image-runtime', 'browser');
    const packed = copied('packed-runtime', 'browser');
    expect(await shippedWorkspacePackageRuntimeDigest(image)).not.toBe(await shippedWorkspacePackageRuntimeDigest(packed));
    expect(await shippedWorkspacePackagePortableRuntimeDigest(image))
      .toBe(await shippedWorkspacePackagePortableRuntimeDigest(packed));
  });

  it('retries interrupted mixed dependency repair without changing package code or publishing partial links', async () => {
    await write('mcp-servers/filesystem/node_modules/nested-dependency/package.json', '{"name":"nested-dependency"}');
    await write('mcp-servers/filesystem/package.json', JSON.stringify({
      name: SHIPPED_MCP_SERVERS[1].packageId, type: 'module',
      dependencies: { 'fixture-dependency': '1.0.0', 'nested-dependency': '1.0.0' },
    }));
    await createWorkspace('repair');
    const dependencies = copied('repair', 'filesystem/node_modules');
    await fs.rm(dependencies, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await fs.writeFile(copied('repair', 'filesystem/src/index.ts'), 'preserved edit');
    const originalSymlink = fs.symlink.bind(fs);
    const spy = jest.spyOn(fs, 'symlink');
    spy.mockImplementationOnce(originalSymlink).mockRejectedValueOnce(Object.assign(new Error('interrupted link'), { code: 'EIO' }));
    try {
      await expect(ensureShippedWorkspacePackages(getWorkspaceDir('repair'), application, ['filesystem'])).rejects.toThrow('interrupted link');
    } finally { spy.mockRestore(); }
    await expect(fs.stat(dependencies)).rejects.toMatchObject({ code: 'ENOENT' });
    await ensureShippedWorkspacePackages(getWorkspaceDir('repair'), application, ['filesystem']);
    expect(await fs.realpath(path.join(dependencies, 'fixture-dependency'))).toBe(await fs.realpath(path.join(application, 'node_modules/fixture-dependency')));
    expect(await fs.realpath(path.join(dependencies, 'nested-dependency'))).toBe(await fs.realpath(path.join(application, 'mcp-servers/filesystem/node_modules/nested-dependency')));
    await expect(fs.readFile(copied('repair', 'filesystem/src/index.ts'), 'utf8')).resolves.toBe('preserved edit');
  });

  it('materializes an enabled package before transport start and leaves custom roots alone', async () => {
    const workspace = getWorkspaceDir('lazy');
    await fs.mkdir(workspace, { recursive: true });
    const config = runWithWorkspace('lazy', () => createShippedServerConfig(SHIPPED_MCP_SERVERS[2]));
    const start = jest.fn(async () => {
      await expect(fs.stat(path.join(workspace, 'mcp-servers/bash/dist/index.js'))).resolves.toBeDefined();
    });
    const transport = { start };
    runWithWorkspace('lazy', () => attachShippedWorkspaceReadiness(transport, config, path.join(workspace, config.rootPath)));
    await transport.start();
    expect(start).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(workspace, 'mcp-servers/browser'))).rejects.toMatchObject({ code: 'ENOENT' });
    const custom = { start: jest.fn(async () => {}) };
    const customStart = custom.start;
    runWithWorkspace('lazy', () => attachShippedWorkspaceReadiness(custom, { ...config, rootPath: 'custom' }, path.join(workspace, 'custom')));
    expect(custom.start).toBe(customStart);
  });
});
