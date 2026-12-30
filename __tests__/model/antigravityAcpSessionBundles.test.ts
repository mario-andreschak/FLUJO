import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as routeSessions from '@/backend/services/model/adapters/antigravityAcpSession';

it('keeps a live session checkpoint and lock held by one module copy from being stolen or swept by the other', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-acp-session-bundles-'));
  const previousDataDir = process.env.FLUJO_DATA_DIR;
  process.env.FLUJO_DATA_DIR = directory;

  let startupSessions!: typeof routeSessions;
  jest.isolateModules(() => {
    startupSessions = jest.requireActual('@/backend/services/model/adapters/antigravityAcpSession');
  });

  const prefixHash = routeSessions.antigravitySessionPrefix({
    systemPrompt: 'Be brief.',
    model: 'm',
    tools: [],
    credential: 'key-0123456789abcdef01234567',
  });
  const savedCheckpoint = {
    profileId: 'key-0123456789abcdef01234567',
    acpSessionId: 'a4789f0f-5d90-42ad-9d89-1b5b47afb8ac',
    prefixHash,
    seenMessageCount: 2,
    leadingSystemMessageCount: 1,
    historyHash: routeSessions.antigravityHistoryHash(
      [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }],
      1,
    ),
  };

  let active: Awaited<ReturnType<typeof routeSessions.openAntigravitySession>> | undefined;
  let afterRelease: Awaited<ReturnType<typeof routeSessions.openAntigravitySession>> | undefined;
  try {
    const seeded = await routeSessions.openAntigravitySession('conv-shared', 'node-1');
    await seeded!.save(savedCheckpoint);
    await seeded!.release();

    active = await routeSessions.openAntigravitySession('conv-shared', 'node-1');
    expect(active).toBeDefined();

    await expect(startupSessions.openAntigravitySession('conv-shared', 'node-1')).resolves.toBeUndefined();

    await startupSessions.sweepAntigravitySessions(
      Date.now() + routeSessions.ANTIGRAVITY_SESSION_TTL_MS + 60_000,
    );

    const filesWhileHeld = await fs.readdir(routeSessions.antigravitySessionsRoot());
    expect(filesWhileHeld.filter(name => name.endsWith('.json'))).toHaveLength(1);
    expect(filesWhileHeld.filter(name => name.endsWith('.lock'))).toHaveLength(1);

    await active!.release();
    active = undefined;

    afterRelease = await startupSessions.openAntigravitySession('conv-shared', 'node-1');
    expect(afterRelease?.record).toMatchObject(savedCheckpoint);
  } finally {
    await active?.release();
    await afterRelease?.release();
    await routeSessions._resetAntigravitySessionSweepForTests();
    await startupSessions._resetAntigravitySessionSweepForTests();
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
