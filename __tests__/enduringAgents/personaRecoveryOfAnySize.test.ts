import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as DOWNLOAD } from '@/app/api/backups/[backupId]/file/route';
import { POST as GO_ON } from '@/app/api/backups/[backupId]/route';
import { GET as LIST, POST as START } from '@/app/api/backups/route';
import { deleteBackup } from '@/backend/services/backups';
import { claimNextPersonaActivity, completePersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { PersonaRecoveryFileReader } from '@/backend/services/enduringAgents/personaRecoveryFiles';
import { previewPersonaRecoveryRestore } from '@/backend/services/enduringAgents/personaRecoveryPlan';
import { openPersonaRecoveryZip, personaRecoveryBytes } from '@/backend/services/enduringAgents/personaRecoveryZip';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import type { BackupJob } from '@/shared/types/backup';
import { getCurrentWorkspace, getWorkspaceDataDir, getWorkspaceDir, runWithWorkspace, workspaceExists } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));
jest.setTimeout(240_000);

const MB = 1024 ** 2;
let sequence = 0;
const fresh = <T>(task: () => Promise<T>) => runWithWorkspace(`persona-any-size-${process.pid}-${++sequence}`, task);

async function digestOf(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function agentWithHome(files: Record<string, string | Buffer> = {}) {
  const { persona } = await createPersonaFromRole({ id: 'persona_any_size', name: 'Collector', initialMemories: [{ content: 'Keep all of it' }] });
  const home = path.join(getWorkspaceDataDir(), 'userdata', 'personas', persona.id);
  await fs.mkdir(home, { recursive: true });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(home, name), content);
  return { persona, home };
}

function request(route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:4200${route}?workspace=${getCurrentWorkspace()}`, {
    method, headers: { host: 'localhost:4200', 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const params = (backupId: string) => ({ params: Promise.resolve({ backupId }) });

async function start(body: unknown): Promise<BackupJob> {
  const response = await START(request('/api/backups', 'POST', body));
  expect(response.status).toBe(202);
  return (await response.json()).backup;
}

async function reached(id: string, ...states: BackupJob['state'][]): Promise<BackupJob> {
  let job: BackupJob | undefined;
  await waitUntil(async () => {
    const { backups } = await (await LIST(request('/api/backups'))).json() as { backups: BackupJob[] };
    job = backups.find(entry => entry.id === id);
    return !!job && [...states, 'failed'].includes(job.state);
  }, { timeoutMs: 200_000 });
  expect(states).toContain(job!.state);
  return job!;
}

describe('a backup of the agents of any size', () => {
  it('moves a home with files larger than every former limit into a new workspace, after a person agreed', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'photos.bin': randomBytes(110 * MB) });
    await fs.writeFile(path.join(home, 'disk-image.bin'), 'begin');
    await fs.truncate(path.join(home, 'disk-image.bin'), 600 * MB);
    const source = getCurrentWorkspace();
    const destination = `${source}-copy`;

    const made = await reached((await start({ selections: ['agents'] })).id, 'finished');
    expect(made).toMatchObject({ backup: { status: 'complete', selectionResults: { agents: 'completed' } }, leftOut: [], bytesDone: made.bytesTotal });
    expect(made.size).toBeGreaterThan(110 * MB);
    expect(made.fileName).toMatch(/^flujo-agents-backup-/);

    const { id } = await start({ selections: ['agents'], from: { backupId: made.id }, destination });
    const { agents } = await reached(id, 'review');
    expect(agents).toMatchObject({ destination, preview: { sourceWorkspace: source, destinationWorkspace: destination, sourceCounts: { personas: 1, home: 2 } } });
    await GO_ON(request(`/api/backups/${id}`, 'POST', { previewToken: 'of something else' }), params(id));
    expect((await reached(id, 'review')).state).toBe('review');
    expect(await workspaceExists(destination)).toBe(false);

    await GO_ON(request(`/api/backups/${id}`, 'POST', { previewToken: agents!.preview!.previewToken }), params(id));
    const restored = await reached(id, 'finished');
    expect(restored).toMatchObject({ restore: { status: 'complete' }, agents: { destination }, bytesDone: restored.bytesTotal });
    const newHome = path.join(getWorkspaceDir(destination), 'userdata', 'personas', persona.id);
    for (const name of ['photos.bin', 'disk-image.bin']) expect(await digestOf(path.join(newHome, name))).toBe(await digestOf(path.join(home, name)));
    await deleteBackup(made.id);
    await runWithWorkspace(destination, async () => {
      expect(await getPersona(persona.id)).toMatchObject({ lifecycleState: 'disabled' });
      expect((await fs.stat(path.join(getWorkspaceDataDir(), 'db/persona-recovery/source.zip'))).nlink).toBe(1);
      expect((await start({ selections: ['agents'] }).then(({ id: again }) => reached(again, 'finished'))).backup?.status).toBe('complete');
    });
  }));

  it('goes on after an interruption without reading again what is in the file', async () => fresh(async () => {
    const { home } = await agentWithHome({ 'a.txt': 'first', 'b.txt': 'second' });
    const archive = path.join(home, '..', '..', 'backup.zip');
    const journal = `${archive}.journal`;
    const stop = new AbortController();
    let files = 0;
    const first = capturePersonaRecovery(archive, {
      journal, signal: stop.signal,
      onFile: async keep => { await keep(); if (files++ === 2) stop.abort(new Error('FLUJO was closed')); },
    });
    await expect(first).rejects.toThrow('FLUJO was closed');
    expect((await fs.readFile(journal, 'utf8')).trim().split('\n')).toHaveLength(2);
    const { size } = await fs.stat(archive);
    const written = await fs.readFile(archive);

    const opened: string[] = [];
    const open = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation((...args: Parameters<typeof fs.open>) => { opened.push(path.basename(String(args[0]))); return open(...args); });
    const { manifest } = await capturePersonaRecovery(archive, { journal });
    jest.restoreAllMocks();
    expect((await fs.readFile(archive)).subarray(0, size)).toEqual(written);
    const [kept] = manifest.files.filter(({ path: name }) => name.startsWith('evidence/') || name.startsWith('flows/'));
    expect(kept).toBeDefined();
    expect(opened.filter(name => name === 'a.txt').length).toBeGreaterThan(0);
    await expect(previewPersonaRecoveryRestore(archive, 'somewhere-new')).resolves.toMatchObject({ captureId: manifest.captureId });
    await expect(fs.access(journal)).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it('lets everybody work while it reads, and holds one moment together when a file changes meanwhile', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'diary.txt': 'monday' });
    const archive = path.join(home, '..', '..', 'backup.zip');
    let changes = 0;
    const { manifest } = await capturePersonaRecovery(archive, {
      onFile: async () => { if (changes < 2) await fs.writeFile(path.join(home, 'diary.txt'), `monday and ${++changes} more`); },
    });
    const input = await openZipInput(archive);
    try {
      const diary = (await openPersonaRecoveryZip(input)).find(({ path: name }) => name === `home/${persona.id}/diary.txt`)!;
      expect((await personaRecoveryBytes(diary)).toString()).toBe('monday and 2 more');
      expect(manifest.files.find(({ path: name }) => name === diary.path)?.bytes).toBe(diary.size);
    } finally { await input.close(); }
  }));

  it('waits until the agents have finished instead of giving up', async () => fresh(async () => {
    const { persona } = await agentWithHome();
    await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'activity', kind: 'assignment', source: { kind: 'assignment', sourceId: 'activity' } });
    const claim = (await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 120_000 }))!;
    const { id } = await start({ selections: ['agents'] });
    await reached(id, 'agents-at-work');
    await completePersonaActivity({
      workspaceId: getCurrentWorkspace(), personaId: persona.id, activityId: claim.activity.id,
      leaseId: claim.lease.id, holderId: claim.lease.holderId, fencingToken: claim.lease.fencingToken, status: 'completed',
    });
    expect((await reached(id, 'finished')).backup?.status).toBe('complete');
  }));

  it('asks for another name when the workspace is there already', async () => fresh(async () => {
    await agentWithHome();
    const made = await reached((await start({ selections: ['agents'] })).id, 'finished');
    const again = { selections: ['agents'], from: { backupId: made.id } };
    expect((await START(request('/api/backups', 'POST', { ...again, destination: '../bad' }))).status).toBe(400);
    const { id } = await start({ ...again, destination: getCurrentWorkspace() });
    expect(await reached(id, 'failed')).toMatchObject({ error: 'destination' });
    await GO_ON(request(`/api/backups/${id}`, 'POST', { destination: `${getCurrentWorkspace()}-new` }), params(id));
    expect((await reached(id, 'review')).agents?.preview?.destinationWorkspace).toBe(`${getCurrentWorkspace()}-new`);
  }));

  it('gives what agents remember only to the computer FLUJO runs on', async () => fresh(async () => {
    await agentWithHome();
    const made = await reached((await start({ selections: ['agents'] })).id, 'finished');
    const passedOn = { 'x-forwarded-for': '203.0.113.7' };
    expect((await DOWNLOAD(request(`/api/backups/${made.id}/file`, 'GET', undefined, passedOn), params(made.id))).status).toBe(403);
    expect((await GO_ON(request(`/api/backups/${made.id}`, 'POST', {}, passedOn), params(made.id))).status).toBe(403);
    expect((await START(request('/api/backups', 'POST', { selections: ['agents'] }, passedOn))).status).toBe(403);
    expect((await DOWNLOAD(request(`/api/backups/${made.id}/file`), params(made.id))).status).toBe(200);
  }));

  it('takes more files than the 60,000 an archive could have', async () => fresh(async () => {
    const root = path.join(getWorkspaceDataDir(), 'many');
    for (let folder = 0; folder < 65; folder++) {
      await fs.mkdir(path.join(root, String(folder)), { recursive: true });
      await Promise.all(Array.from({ length: 1000 }, (_, index) => fs.writeFile(path.join(root, String(folder), `${index}`), '')));
    }
    expect(await new PersonaRecoveryFileReader(getWorkspaceDataDir()).scan('many')).toHaveLength(65_000);
  }));
});
