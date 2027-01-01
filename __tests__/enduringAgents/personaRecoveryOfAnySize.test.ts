import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as DOWNLOAD } from '@/app/api/backups/[backupId]/file/route';
import { POST as GO_ON } from '@/app/api/backups/[backupId]/route';
import { GET as LIST, POST as START } from '@/app/api/backups/route';
import { deleteBackup } from '@/backend/services/backups';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { PersonaRecoveryFileReader } from '@/backend/services/enduringAgents/personaRecoveryFiles';
import { previewPersonaRecovery, restorePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import { openPersonaRecoveryZip, personaRecoveryBytes } from '@/backend/services/enduringAgents/personaRecoveryZip';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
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
  }, { waitingFor: `backup ${id} to finish` });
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
    await GO_ON(request(`/api/backups/${id}`, 'POST', { confirmed: 'yes' }), params(id));
    expect((await reached(id, 'review')).state).toBe('review');
    expect(await workspaceExists(destination)).toBe(false);

    await GO_ON(request(`/api/backups/${id}`, 'POST', { confirmed: true }), params(id));
    const restored = await reached(id, 'finished');
    expect(restored).toMatchObject({ restore: { status: 'complete' }, agents: { destination }, bytesDone: restored.bytesTotal });
    const newHome = path.join(getWorkspaceDir(destination), 'userdata', 'personas', persona.id);
    for (const name of ['photos.bin', 'disk-image.bin']) expect(await digestOf(path.join(newHome, name))).toBe(await digestOf(path.join(home, name)));
    const saveAgain = () => runWithWorkspace(destination, async () => {
      const { id: again } = await start({ selections: ['agents'] });
      expect((await reached(again, 'finished')).backup?.status).toBe('complete');
      await deleteBackup(again);
    });
    expect(await runWithWorkspace(destination, () => getPersona(persona.id))).toMatchObject({ lifecycleState: 'disabled' });
    await saveAgain();
    await deleteBackup(made.id);
    await saveAgain();
  }));

  it('goes on after an interruption where it was, also when agents have worked since', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'a.txt': 'first', 'b.txt': 'second', 'c.txt': 'third' });
    const archive = path.join(home, '..', '..', 'backup.zip');
    const journal = `${archive}.journal`;
    const stop = new AbortController();
    const first = capturePersonaRecovery(archive, {
      journal, signal: stop.signal,
      onFile: async keep => { await keep(); if ((await fs.readFile(journal, 'utf8')).includes('home/')) stop.abort(new Error('FLUJO was closed')); },
    });
    await expect(first).rejects.toThrow('FLUJO was closed');
    const written = await fs.readFile(archive);

    await updatePersonaSettings(persona.id, { name: 'Renamed since' });
    await fs.writeFile(path.join(home, 'a.txt'), 'changed since');
    await fs.rm(path.join(home, 'b.txt'));
    const { manifest, leftOut } = await capturePersonaRecovery(archive, { journal });
    expect((await fs.readFile(archive)).subarray(0, written.length)).toEqual(written);
    expect(leftOut).toEqual([]);
    expect(manifest.files.map(({ path: name }) => name).filter(name => name.startsWith('home/'))).toEqual(['a.txt', 'c.txt'].map(name => `home/${persona.id}/${name}`));
    await expect(previewPersonaRecovery(archive, 'somewhere-new')).resolves.toMatchObject({ captureId: manifest.captureId });
    await expect(fs.access(journal)).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it('knows after an interruption and on a full disk what is there already and how much room the rest takes', async () => fresh(async () => {
    const { home } = await agentWithHome({ 'a.bin': randomBytes(3 * MB), 'b.bin': randomBytes(3 * MB) });
    const archive = path.join(home, '..', '..', 'backup.zip');
    const journal = `${archive}.journal`;
    const told: number[][] = [];
    const onProgress = (...progress: number[]) => { told.push(progress); };
    const stop = new AbortController();
    await expect(capturePersonaRecovery(archive, {
      journal, signal: stop.signal,
      onFile: async keep => { await keep(); if ((await fs.readFile(journal, 'utf8')).includes('a.bin')) stop.abort(new Error('FLUJO was closed')); },
    })).rejects.toThrow('FLUJO was closed');

    await expect(capturePersonaRecovery(archive, { journal, onProgress, onFile: async () => {
      if (told.at(-1)![0] > told[0][0]) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    } })).rejects.toThrow('disk full');
    const [[done, , room]] = told;
    expect(done).toBeGreaterThan(3 * MB);
    expect(room).toBe(3 * MB);
    expect(told.at(-1)).toEqual(told[0]);
    await capturePersonaRecovery(archive, { journal, onProgress });
    expect(told.at(-1)![0]).toBe(told.at(-1)![1]);
  }));

  it('tells how much room a new workspace takes when the disk was full, without the file that is already there', async () => fresh(async () => {
    const { home } = await agentWithHome({ 'photos.bin': randomBytes(3 * MB) });
    const archive = path.join(home, '..', '..', 'backup.zip');
    await capturePersonaRecovery(archive);
    const told: Array<number | undefined> = [];
    await expect(restorePersonaRecovery(archive, `${getCurrentWorkspace()}-full`, {
      giveArchive: true, onProgress: (_done, _total, roomToCome) => { told.push(roomToCome); },
      onCheckpoint: async checkpoint => { if (checkpoint === 'staged') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
    })).rejects.toThrow('disk full');
    expect(told.at(-1)).toBeGreaterThan(3 * MB);
    expect(told.at(-1)).toBeLessThan(4 * MB);
  }));

  it('is made while agents work and programs write in their homes', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'diary.txt': 'monday', 'gone.txt': 'soon', 'state.db': 'SQLite format 3\0' });
    await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'activity', kind: 'assignment', source: { kind: 'assignment', sourceId: 'activity' } });
    expect(await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 120_000 })).not.toBeNull();
    const archive = path.join(home, '..', '..', 'backup.zip');
    let changes = 0;
    const { leftOut } = await capturePersonaRecovery(archive, {
      onFile: async () => {
        await fs.rm(path.join(home, 'gone.txt'), { force: true });
        await fs.writeFile(path.join(home, 'diary.txt'), `monday and ${++changes} more`);
      },
    });
    expect(leftOut).toEqual([]);
    const input = await openZipInput(archive);
    try {
      const files = await openPersonaRecoveryZip(input);
      const homeFiles = files.filter(({ path: name }) => name.startsWith('home/'));
      expect(homeFiles.map(({ path: name }) => path.basename(name))).toEqual(['diary.txt', 'state.db']);
      expect((await personaRecoveryBytes(homeFiles[0])).toString()).toMatch(/^monday and \d+ more$/);
    } finally { await input.close(); }
    await expect(previewPersonaRecovery(archive, 'somewhere-new')).resolves.toMatchObject({ sourceCounts: { personas: 1, home: 2 } });
  }));

  it('names a file that cannot be read to its end, and nothing of it stays in the backup', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'broken.bin': randomBytes(3 * MB), 'whole.txt': 'all of it' });
    const archive = path.join(home, '..', '..', 'backup.zip');
    const open = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (path.basename(String(args[0])) !== 'broken.bin') return handle;
      const createStream = handle.createReadStream.bind(handle);
      return Object.assign(handle, { createReadStream: (options: Parameters<typeof createStream>[0]) => {
        const stream = createStream(options);
        stream.once('data', () => stream.destroy(new Error('EIO: the disk is worn out')));
        return stream;
      } });
    });
    const { leftOut, size } = await capturePersonaRecovery(archive);
    jest.restoreAllMocks();
    expect(leftOut).toEqual([{ selection: 'agents', name: `${persona.id}/broken.bin`, reason: 'unreadable' }]);
    expect(size).toBeLessThan(MB);
    await expect(previewPersonaRecovery(archive, 'somewhere-new')).resolves.toMatchObject({ sourceCounts: { home: 1 } });
  }));

  it('goes on with a restore into a workspace in use after an interruption, and changes nothing that is there', async () => fresh(async () => {
    const { persona, home } = await agentWithHome({ 'photos.bin': randomBytes(12 * MB), 'notes.txt': 'as saved' });
    const archive = path.join(home, '..', '..', 'backup.zip');
    await capturePersonaRecovery(archive);
    const destination = `${getCurrentWorkspace()}-in-use`;
    await runWithWorkspace(destination, async () => {
      const newHome = path.join(getWorkspaceDataDir(), 'userdata', 'personas', persona.id);
      await fs.mkdir(newHome, { recursive: true });
      await fs.writeFile(path.join(newHome, 'notes.txt'), 'written here');
      const stop = new AbortController();
      const first = restorePersonaRecovery(archive, destination, {
        signal: stop.signal,
        onProgress: () => { void fs.access(path.join(newHome, 'photos.bin')).then(() => stop.abort(new Error('FLUJO was closed')), () => undefined); },
      });
      await first.catch(error => expect(error).toMatchObject({ message: 'FLUJO was closed' }));
      expect(await restorePersonaRecovery(archive, destination)).toMatchObject({ workspace: destination });
      expect(await getPersona(persona.id)).toMatchObject({ lifecycleState: 'disabled' });
      expect(await digestOf(path.join(newHome, 'photos.bin'))).toBe(await digestOf(path.join(home, 'photos.bin')));
      expect(await fs.readFile(path.join(newHome, 'notes.txt'), 'utf8')).toBe('written here');
    });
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
