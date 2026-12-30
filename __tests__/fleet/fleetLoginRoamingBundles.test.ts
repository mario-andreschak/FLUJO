import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FleetLoginPushResult } from '@/shared/types/fleet';
import { waitUntil } from '../helpers/waitFor';

type Roaming = typeof import('@/backend/services/fleet/loginRoaming');
type CodexLoginMod = typeof import('@/backend/services/fleet/codexLogin');

function auth(refreshToken: string, minute: number): Buffer {
  return Buffer.from(
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: `access-${refreshToken}`, refresh_token: refreshToken, id_token: 'id' },
      last_refresh: new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString(),
    }),
  );
}

it('serializes a route login push with an in-flight watcher step across separate module copies so an older reply cannot overwrite a newer push', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-roaming-bundles-'));
  const previousDataDir = process.env.FLUJO_DATA_DIR;
  process.env.FLUJO_DATA_DIR = directory;

  let currentAuth: Buffer | undefined = auth('r2', 5);
  let pauseNextTakeAnswerRead = false;
  let pausedInTakeAnswer = false;
  let releaseTakeAnswer!: () => void;
  const takeAnswerGate = new Promise<void>(resolve => {
    releaseTakeAnswer = resolve;
  });

  const loadCopy = (): Roaming => {
    let loaded!: Roaming;
    jest.isolateModules(() => {
      const actualCodex = jest.requireActual('@/backend/services/fleet/codexLogin') as CodexLoginMod;
      jest.doMock('@/backend/services/fleet/codexLogin', () => ({
        ...actualCodex,
        readCodexLogin: async () => {
          const snapshot = currentAuth ? actualCodex.describeCodexLogin(currentAuth) : null;
          if (pauseNextTakeAnswerRead) {
            pauseNextTakeAnswerRead = false;
            pausedInTakeAnswer = true;
            await takeAnswerGate;
          }
          return snapshot;
        },
        writeCodexLogin: async (bytes: Buffer) => {
          actualCodex.describeCodexLogin(bytes);
          currentAuth = bytes;
        },
      }));
      jest.doMock('@/backend/services/fleet/client', () => ({
        fleetJson: async (): Promise<FleetLoginPushResult> => {
          pauseNextTakeAnswerRead = true;
          return {
            kept: 'mine',
            login: actualCodex.envelopeOf(actualCodex.describeCodexLogin(auth('r3', 10))),
          };
        },
        fleetFetch: jest.fn(),
      }));
      jest.doMock('@/backend/services/fleet/links', () => ({
        getLink: async (other: string) => ({ machineId: other, card: { name: other } }),
        updateLink: async () => undefined,
      }));
      jest.doMock('@/backend/services/fleet/events', () => ({ recordFleetEvent: jest.fn() }));
      loaded = require('@/backend/services/fleet/loginRoaming') as Roaming;
    });
    return loaded;
  };

  const watcherCopy = loadCopy();
  const routeCopy = loadCopy();
  const actualCodex = jest.requireActual('@/backend/services/fleet/codexLogin') as CodexLoginMod;

  try {
    const initial = actualCodex.describeCodexLogin(auth('r1', 0));
    await watcherCopy.noteLoginCopied('laptop', initial);
    await watcherCopy.noteLoginCopied('cloud', initial);

    const watcherRound = watcherCopy.roamOnce();
    await waitUntil(() => pausedInTakeAnswer, {
      waitingFor: 'the watcher copy to pause inside takeAnswer after reading r2',
    });

    const routePush = routeCopy.receiveLoginPush(
      { peerId: 'cloud', scopes: ['logins'] },
      actualCodex.envelopeOf(actualCodex.describeCodexLogin(auth('r4', 15))),
    );

    await Promise.resolve();
    releaseTakeAnswer();

    await Promise.all([watcherRound, routePush]);

    const finalToken = (JSON.parse(currentAuth!.toString()) as { tokens: { refresh_token: string } }).tokens.refresh_token;
    expect(finalToken).toBe('r4');
    expect((await routeCopy.readRoamingState())?.refreshTokenHash).toBe(
      actualCodex.describeCodexLogin(auth('r4', 15)).refreshTokenHash,
    );
  } finally {
    releaseTakeAnswer();
    watcherCopy.stopLoginRoaming();
    routeCopy.stopLoginRoaming();
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
