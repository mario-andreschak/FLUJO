import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalInstanceProof, ensurePrivateDirectory, findLocalInstance, prepareLocalInstance, privateStorageFailureStage, readPrivateJson, runPatiently, writePrivateJson } from './local-instance.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'flujo-native-private-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^flujo-native-private-/);
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function powershell(script, filename) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  return execFileSync(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 15_000, encoding: 'utf8', maxBuffer: 1024,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, FLUJO_TEST_PATH: filename } });
}

test('native private instance registers, reads and cleans its disposable descriptor on this platform', async (t) => {
  const root = await fixture(t);
  if (process.platform === 'win32') {
    const sameOwner = powershell('$identity = [Security.Principal.WindowsIdentity]::GetCurrent(); [Console]::Out.Write($identity.User.Value -eq $identity.Owner.Value)', root);
    t.diagnostic(`Windows effective token owner is its user: ${sameOwner}`);
  }
  let instance;
  try {
    instance = await prepareLocalInstance({
      env: { FLUJO_EXPOSURE_MODE: 'localhost', FLUJO_DATA_DIR: path.join(root, 'data'), FLUJO_LOCAL_INSTANCE_DIR: path.join(root, 'instances') },
      args: ['start', '-p', '4210', '-H', '127.0.0.1'], appRoot: root,
    });
    await instance.register(process.pid);
    const filename = path.join(root, 'instances', `${instance.env.FLUJO_LOCAL_INSTANCE_ID}.json`);
    const record = await readPrivateJson(filename);
    assert.equal(record.pid, process.pid);
    assert.equal(record.origin, 'http://127.0.0.1:4210');
    assert.equal(record.token, instance.env.FLUJO_SNAPSHOT_CONTROL_TOKEN);
    instance.cleanup();
    assert.deepEqual(await readdir(path.join(root, 'instances')), []);
  } catch (error) {
    t.diagnostic(`Private storage failure stage: ${privateStorageFailureStage(error) || 'unspecified'}`);
    throw error;
  } finally { instance?.cleanup(); }
});

test('a private record with a newly introduced outside reader is refused without leaking details', async (t) => {
  const root = await fixture(t);
  const filename = path.join(root, 'instances', 'synthetic.json');
  await writePrivateJson(filename, { token: 'synthetic-private-value' });
  if (process.platform === 'win32') {
    powershell(String.raw`
$ErrorActionPreference = 'Stop'
$p = [Environment]::GetEnvironmentVariable('FLUJO_TEST_PATH')
$acl = [IO.File]::GetAccessControl($p)
$sid = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::Read, [Security.AccessControl.AccessControlType]::Allow)
$acl.AddAccessRule($rule)
[IO.File]::SetAccessControl($p, $acl)
`, filename);
  } else await chmod(filename, 0o644);
  await assert.rejects(readPrivateJson(filename), (error) => {
    assert.match(error.message, /unsafe/);
    assert.ok(!error.message.includes(filename));
    assert.ok(!error.message.includes('synthetic-private-value'));
    if (process.platform === 'win32') assert.equal(privateStorageFailureStage(error), 'windows-verify');
    return true;
  });
});

test('records behind a link are kept at their real place, private there', async (t) => {
  const root = await fixture(t);
  const target = await ensurePrivateDirectory(path.join(root, 'target'));
  const linked = path.join(root, 'linked');
  await symlink(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const instance = await prepareLocalInstance({ env: { FLUJO_EXPOSURE_MODE: 'localhost', FLUJO_LOCAL_INSTANCE_DIR: linked }, appRoot: root });
  await instance.register(process.pid);
  const [record] = await readdir(target);
  assert.equal((await readPrivateJson(path.join(target, record))).pid, process.pid);
  instance.cleanup();
  assert.deepEqual(await readdir(target), []);
});

test('storage diagnostics permit only fixed stage labels', () => {
  for (const error of [undefined, null, new Error('sensitive detail'), { storageStage: 'C:/private/path' }, { storageStage: 'windows-verify\nsecret' }]) {
    assert.equal(privateStorageFailureStage(error), undefined);
  }
  assert.equal(privateStorageFailureStage({ storageStage: 'windows-helper-timeout' }), 'windows-helper-timeout');
});

test('a Windows helper that ran out of time starts again with more time, other failures end at once', async () => {
  const timeouts = [];
  const slowThenFine = async (_file, _args, options) => {
    timeouts.push(options.timeout);
    if (timeouts.length < 3) throw Object.assign(new Error('timed out'), { killed: true });
    return { stdout: 'private' };
  };
  assert.deepEqual(await runPatiently(slowThenFine, 'powershell.exe', [], { windowsHide: true }, [10, 20, 40, 80]), { stdout: 'private' });
  assert.deepEqual(timeouts, [10, 20, 40]);

  let calls = 0;
  const broken = async () => { calls += 1; throw Object.assign(new Error('exit 1'), { killed: false }); };
  await assert.rejects(runPatiently(broken, 'powershell.exe', [], {}, [10, 20]), /exit 1/);
  assert.equal(calls, 1);

  const alwaysSlow = async () => { throw Object.assign(new Error('timed out'), { killed: true }); };
  await assert.rejects(runPatiently(alwaysSlow, 'powershell.exe', [], {}, [10, 20]), (error) => error.killed === true);
});

async function publishedFlujo(t, { dataRoot, directory, token = 'a'.repeat(64), answersAs = token }) {
  let record;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, record.origin);
    const proof = createLocalInstanceProof(url.searchParams.get('nonce'), {
      FLUJO_LOCAL_INSTANCE_ID: record.instanceId, FLUJO_LOCAL_INSTANCE_ORIGIN: record.origin, FLUJO_SNAPSHOT_CONTROL_TOKEN: answersAs,
    });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(url.pathname === '/api/cloud/instance' ? proof : {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  record = { format: 'flujo-local-instance', version: 1, instanceId: '11111111-1111-4111-8111-111111111111', origin: `http://127.0.0.1:${server.address().port}`, token, dataRoot, pid: process.pid };
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${record.instanceId}.json`), JSON.stringify(record));
  return { port: String(server.address().port) };
}

test('finds the FLUJO that already serves a data folder, and only for that folder', async (t) => {
  const root = await fixture(t);
  const directory = path.join(root, 'instances');
  const env = { FLUJO_LOCAL_INSTANCE_DIR: directory };
  const dataRoot = path.join(root, 'data');
  assert.equal(await findLocalInstance({ dataRoot, env }), null);
  const { port } = await publishedFlujo(t, { dataRoot, directory });
  assert.deepEqual(await findLocalInstance({ dataRoot, env }), { port });
  assert.equal(await findLocalInstance({ dataRoot: path.join(root, 'other'), env }), null);
});

test('a record left behind, or one another program answers for, is not a running FLUJO', async (t) => {
  const root = await fixture(t);
  const env = { FLUJO_LOCAL_INSTANCE_DIR: path.join(root, 'instances') };
  const dataRoot = path.join(root, 'data');
  await publishedFlujo(t, { dataRoot, directory: env.FLUJO_LOCAL_INSTANCE_DIR, answersAs: 'c'.repeat(64) });
  await writeFile(path.join(env.FLUJO_LOCAL_INSTANCE_DIR, 'damaged.json'), '{');
  assert.equal(await findLocalInstance({ dataRoot, env, waitMs: 0 }), null);
  assert.equal(await findLocalInstance({ dataRoot, env, waitMs: 60_000, runs: () => false }), null);
});

test('recognises a FLUJO opened to the network by the note in its data folder, on any port and also while it asks for a sign-in', async (t) => {
  const root = await fixture(t);
  const env = { FLUJO_LOCAL_INSTANCE_DIR: path.join(root, 'instances') };
  const dataRoot = path.join(root, 'data');
  const server = http.createServer((_request, response) => { response.writeHead(401); response.end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = String(server.address().port);
  await mkdir(path.join(dataRoot, 'running'), { recursive: true });
  await writeFile(path.join(dataRoot, 'running', 'damaged.json'), '{');
  await writeFile(path.join(dataRoot, 'running', 'run.json'), JSON.stringify({ owner: { pid: process.pid }, port }));
  assert.deepEqual(await findLocalInstance({ dataRoot, port: '4200', env }), { port });
  assert.equal(await findLocalInstance({ dataRoot, port, env, runs: () => false }), null);
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  assert.equal(await findLocalInstance({ dataRoot, port, env }), null);
});

test('recognises an older FLUJO opened to the network by the folder of its tool servers', async (t) => {
  const root = await fixture(t);
  const env = { FLUJO_LOCAL_INSTANCE_DIR: path.join(root, 'instances') };
  const dataRoot = path.join(root, 'data');
  const server = http.createServer((_request, response) => response.end(JSON.stringify({ mcpServersDir: path.join(dataRoot, 'workspaces', 'default-workspace', 'mcp-servers') })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const port = String(server.address().port);
  assert.deepEqual(await findLocalInstance({ dataRoot, port, env }), { port });
  assert.equal(await findLocalInstance({ dataRoot: path.join(root, 'other'), port, env }), null);
});
