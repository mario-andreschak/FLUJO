import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { STOP_GRACE_MS } from '../bin/server-stop.mjs';
import { RESULT_PREFIX, VOICE_LIMITS } from './container-smoke/inside.mjs';
import { checkContainerBase, fleetCardAnswers, fleetSealEnv, mountedFolders, parseOptions, plainFleetProblem, readPhaseResult, summarize } from './smoke-container-image.mjs';
import { containerBaseRecord } from './verify-ci-node.mjs';

test('options need an image and an absolute report path', () => {
  assert.deepEqual(parseOptions(['--image', 'sha256:abc']), { image: 'sha256:abc', report: undefined, keep: false });
  assert.throws(() => parseOptions([]), /--image needs/);
  assert.throws(() => parseOptions(['--image', 'img', '--report', 'relative.json']), /absolute path/);
  assert.throws(() => parseOptions(['--image', 'img; rm -rf /']), /--image needs/);
  assert.throws(() => parseOptions(['--image', 'img', '--unknown']), /Unknown option/);
});

test('Docker Compose waits longer than the launcher before it ends FLUJO by force', async () => {
  const compose = await readFile(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.ok(Number(/stop_grace_period: (\d+)s/.exec(compose)?.[1]) * 1000 > STOP_GRACE_MS);
});

test('the last result line of a phase is read; other output is ignored', () => {
  const stdout = ['starting', `${RESULT_PREFIX}{"ok":false,"error":"old"}`, 'noise', `${RESULT_PREFIX}{"ok":true,"phase":"voice"}`, ''].join('\n');
  assert.deepEqual(readPhaseResult(stdout), { ok: true, phase: 'voice' });
  assert.equal(readPhaseResult('no result here'), undefined);
});

test('the registry check reads the pinned index from the mirror, then Docker Hub, and refuses other bytes', async () => {
  const record = containerBaseRecord();
  const index = { schemaVersion: 2, mediaType: record.mediaType, manifests: [
    { digest: record.linuxAmd64, platform: { os: 'linux', architecture: 'amd64' } }] };
  const bytes = Buffer.from(JSON.stringify(index));
  const matching = { ...record, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://mirror.gcr.io/')) return new Response('down', { status: 503 });
    if (url.startsWith('https://auth.docker.io/')) return Response.json({ token: 'anonymous' });
    return new Response(bytes);
  };
  const pause = async () => {};
  assert.deepEqual(await checkContainerBase({ fetchImpl, pause, record: matching }),
    { reference: record.reference, registry: 'Docker Hub', linuxAmd64: record.linuxAmd64 });
  assert.equal(calls.filter((url) => url.startsWith('https://mirror.gcr.io/')).length, 3);
  assert.ok(calls.includes(`https://registry-1.docker.io/v2/library/node/manifests/${matching.digest}`));
  // Bytes that do not hash to the recorded digest are refused at once, not retried elsewhere.
  calls.length = 0;
  await assert.rejects(checkContainerBase({ fetchImpl, pause }), /differs from the pinned container base digest/);
  assert.equal(calls.filter((url) => url.startsWith('https://registry-1.docker.io/')).length, 1);
  await assert.rejects(checkContainerBase({ fetchImpl: async () => { throw new Error('offline'); }, pause: async () => {} }), /could not be read from any registry/);
});

test('the summary lists every check, the voice timings and the limits they were held to', () => {
  const run = (totalMs, beforeModelMs, mcpLists, saves, claimed = false) => ({ totalMs, beforeModelMs, mcpLists, saves, claimed });
  const scenarios = Object.fromEntries(['direct', 'tool', 'continue'].map((scenario) => [scenario,
    { runs: [run(3000, 1500, 2, 8), run(900, 200, 1, 3, true), run(800, 180, 1, 3)] }]));
  const text = summarize({ result: 'passed', imageId: 'sha256:1', node: 'v24.22.1', checks: [{ title: 'Health', result: 'passed' }, { title: 'Chat', result: 'failed', error: 'no answer\nlogs' }],
    phases: { voice: { scenarios, limits: VOICE_LIMITS } } });
  assert.match(text, /PASS Health/);
  assert.match(text, /FAIL Chat: no answer\n/);
  assert.match(text, /\| turn \| first run \| later runs \|/);
  assert.match(text, /\| tool \| 3000 \| 850 \| 190 \| 1 of 2 \| 1 \| 3 \|/);
  assert.match(text, /Limits: later direct calls and tool turns take the ready Claude process \(1 miss allowed\); .* continued turn saves at most 2 times\./);
  assert.doesNotMatch(summarize({ result: 'failed', checks: [], phases: {} }), /Voice check/);
});

function signedCard() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' }).x;
  const raw = createHash('sha256').update(Buffer.from(key, 'base64url')).digest();
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0; let value = 0; let id = '';
  for (const byte of raw) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { id += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  const card = { protocol: 1, machineId: `m_${id.slice(0, 26)}`, publicKey: key, name: 'container', kind: 'docker', flujoVersion: '3.50.3',
    platform: 'linux', addresses: [], issuedAt: '2026-12-21T10:00:00.000Z' };
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(card).sort(([a], [b]) => (a < b ? -1 : 1))));
  return { card, signature: sign(null, Buffer.from(canonical), privateKey).toString('base64url') };
}

const answer = (status, body) => async () => ({ status, json: async () => body });

test('the fleet card check passes on a card signed by the key it names', async () => {
  const body = signedCard();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(url); return answer(200, body)(url, init); };
  assert.deepEqual(await fleetCardAnswers(4321, { fetchImpl }), { machineId: body.card.machineId });
  assert.deepEqual(calls, ['http://127.0.0.1:4321/api/fleet/protocol/card']);
});

test('the fleet card check fails without a card, on a wrong signature and on a machine id of another key', async () => {
  const body = signedCard();
  await assert.rejects(fleetCardAnswers(1, { fetchImpl: answer(404, { error: 'Not found' }) }), /answered 404 \{"error":"Not found"\}/);
  await assert.rejects(fleetCardAnswers(1, { fetchImpl: answer(200, { error: 'locked' }) }), /not a signed card/);
  await assert.rejects(fleetCardAnswers(1, { fetchImpl: answer(200, { ...body, card: { ...body.card, name: 'changed' } }) }), /signature does not match/);
  const other = signedCard();
  await assert.rejects(fleetCardAnswers(1, { fetchImpl: answer(200, { ...body, card: { ...body.card, machineId: other.card.machineId } }) }), /does not belong to its key/);
});

test('the container gets its own fleet sealing secret, as Fleet gives every cloud machine', () => {
  const [flag, value] = fleetSealEnv();
  assert.equal(flag, '--env');
  const [name, secret] = value.split('=');
  assert.equal(name, 'FLUJO_FLEET_SEAL_SECRET');
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(fleetSealEnv()[1], value);
});

test('a plain container passes only when its Fleet page opens and says its keys have basic protection', () => {
  const card = { status: 200, body: signedCard() };
  const overview = (secrets, machineId = card.body.card.machineId) => ({ status: 200, body: { thisMachine: { machineId }, secrets } });
  assert.equal(plainFleetProblem({ card, overview: overview({ protection: 'basic', keyStore: 'none' }) }), null);
  const failed = { status: 500, body: { error: 'Fleet cannot keep secrets on this machine yet.' } };
  assert.match(plainFleetProblem({ card, overview: failed }), /Fleet page cannot open: it answered 500 .*cannot keep secrets/);
  assert.match(plainFleetProblem({ card: { status: 500, body: { error: 'x' } }, overview: failed }), /fleet card answered 500/);
  assert.match(plainFleetProblem({ card, overview: overview(undefined) }), /does not say that its keys have basic protection \(null\)/);
  assert.match(plainFleetProblem({ card, overview: overview({ protection: 'system-key' }) }), /does not say/);
  assert.match(plainFleetProblem({ card, overview: overview({ protection: 'basic', problem: { code: 'KEY_SECRET_MISSING' } }) }), /does not say/);
  assert.match(plainFleetProblem({ card, overview: overview({ protection: 'basic' }, 'm_other') }), /another machine/);
  assert.match(plainFleetProblem({ error: 'fetch failed' }), /could not be read inside the container \(fetch failed\)/);
});

test('a plain container starts with the empty folders docker-compose.yml mounts', async () => {
  const compose = await readFile(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.deepEqual(mountedFolders(compose), ['/app/data', '/app/data/workspaces', '/app/data/workspaces/default-workspace/db',
    '/app/data/workspaces/default-workspace/mcp-servers'].flatMap((folder) => ['--volume', folder]));
  assert.throws(() => mountedFolders('services:'), /keeps no folder/);
});
