import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/backend/services/originalOwner/authority', () => {
  const actual = jest.requireActual('@/backend/services/originalOwner/authority') as typeof import('@/backend/services/originalOwner/authority');
  return {
    ...actual,
    assertOriginalOwnerAuthority: jest.fn((value: unknown) => actual.assertOriginalOwnerAuthority(value)),
  };
});

import { withSnapshotStoreLease } from '@/backend/services/snapshot/snapshotLock';
import { withPrivateApprovalLedgerLock } from '@/backend/services/security/privateApprovalLedgerLock';
import { approveBundledHostConsent, previewBundledHostConsent } from '@/backend/services/security/bundledMcpConsent';
import {
  mutateOriginalOwnerBook,
  originalOwnerFilename,
  readOriginalOwnerBook,
} from '@/backend/services/originalOwner/store';
import {
  dispatchOriginalOwnerModelRequest,
  issueOriginalOwnerModelStep,
} from '@/backend/services/originalOwner/sender';
import { prepareNativeToolEffect } from '@/backend/services/originalOwner/nativeToolEffects';
import {
  assertOriginalOwnerAuthority,
  type OriginalOwnerAuthority,
  type OriginalOwnerBinding,
} from '@/backend/services/originalOwner/authority';
import {
  accountModelPlan,
  bytesDigest,
  ownerDigest,
  type OriginalOwnerBook,
} from '@/backend/services/originalOwner/types';
import {
  _clearKvStoreSettingsCache,
  _setKvStoreDirForTests,
  evictKvStoreWorkspaceCache,
  kvGet,
  kvSet,
} from '@/backend/services/kvStore';
import { deleteWorkspace } from '@/backend/services/workspace/workspaceDeletion';
import {
  createWorkspace,
  ensureWorkspaceDirs,
  getCurrentWorkspace,
  getWorkspaceDataDir,
  getWorkspaceDir,
  removeWorkspace,
  renameWorkspace,
  runWithWorkspace,
} from '@/utils/workspace';
import {
  decryptWithPassword,
  encryptWithPassword,
  unlockValidatedWorkerTransfer,
} from '@/utils/encryption/secure';
import { lockServer } from '@/utils/encryption/session';
import {
  keyId,
  metadataRevision,
  newKeyring,
  serializeKeyring,
  wrapKeyring,
} from '@/utils/encryption/format';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import { modelService } from '@/backend/services/model';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { ensureShippedWorkspacePackages } from '@/backend/services/mcp/shippedWorkspacePackages';
import { replaceServerConfigs } from '@/backend/services/mcp/config';
import { issueOwnerCredential, ownerPolicySchema } from '@/backend/services/security/ownerCredentials';
import { ownerPolicyRevision } from '@/backend/services/security/ownerPolicy';

function privateTempParent(): string {
  return path.resolve(process.platform === 'win32' ? process.env.LOCALAPPDATA ?? os.tmpdir() : os.tmpdir());
}

function makeErrno(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

function tryResolveWindowsShortPath(longPath: string): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'cmd.exe',
      ['/d', '/s', '/c', `for %I in ("${longPath}") do @echo %~sI`],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
    if (out && out.includes('~') && path.resolve(out).toLowerCase() !== path.resolve(longPath).toLowerCase()) {
      return out;
    }
  } catch {
    return null;
  }
  return null;
}

describe('swarm storage, locking, and Windows 8.3 path fixes (#15.2–#15.6)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    const actualAuthority = jest.requireActual('@/backend/services/originalOwner/authority') as typeof import('@/backend/services/originalOwner/authority');
    jest.mocked(assertOriginalOwnerAuthority).mockImplementation((value: unknown) =>
      actualAuthority.assertOriginalOwnerAuthority(value),
    );
  });

  describe('#15.2 snapshotLock orphaned retire.json & transient directory rename self-healing', () => {
    let dir: string;
    let root: string;
    let lock: string;

    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-swarm-snaplock-'));
      root = path.join(dir, 'snapshots');
      lock = `${root}.operation-lock`;
    });

    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it('retries transient EPERM on directory rename during lease retirement and leaves no lock residue', async () => {
      const realRename = fs.rename.bind(fs);
      let retireRenameFailures = 0;
      jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (String(from) === lock && String(to).startsWith(`${lock}.retired-`) && retireRenameFailures < 2) {
          retireRenameFailures += 1;
          throw makeErrno('EPERM', 'simulated Windows reader holding directory handle');
        }
        return realRename(from, to);
      });

      const result = await withSnapshotStoreLease(root, 'capture', async () => 'captured-ok');
      expect(result).toBe('captured-ok');
      expect(retireRenameFailures).toBe(2);
      expect(await fs.readdir(dir)).toEqual([]);
    });

    it('rolls back retire.json and allows same-process self-healing when release directory rename fails persistently', async () => {
      const realRename = fs.rename.bind(fs);
      let blockRetireRename = true;
      jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (blockRetireRename && String(from) === lock && String(to).startsWith(`${lock}.retired-`)) {
          throw makeErrno('EIO', 'persistent filesystem failure during retire');
        }
        return realRename(from, to);
      });

      await expect(withSnapshotStoreLease(root, 'capture', async () => 'first')).rejects.toMatchObject({ code: 'EIO' });
      expect(await fs.readdir(lock)).toEqual(['owner.json']);

      blockRetireRename = false;
      await expect(withSnapshotStoreLease(root, 'read', async () => 'recovered')).resolves.toBe('recovered');
      expect(await fs.readdir(dir)).toEqual([]);
    });

    it('reclaims .operation-lock across restarts when orphaned valid or torn retire.json exists inside lock dir', async () => {
      await fs.mkdir(lock, { mode: 0o700 });
      const deadOwner = {
        pid: 99999999,
        ownerId: randomUUID(),
        startedAt: new Date().toISOString(),
        operation: 'capture',
        identity: { pid: 99999999, processInstanceId: 'dead-instance-1' },
      };
      const ownerBytes = Buffer.from(JSON.stringify(deadOwner), 'utf8');
      const ownerDigest = createHash('sha256').update(ownerBytes).digest('hex');
      await fs.writeFile(path.join(lock, 'owner.json'), ownerBytes, { mode: 0o600 });
      await fs.writeFile(
        path.join(lock, 'retire.json'),
        JSON.stringify({ nonce: randomUUID(), targetDigest: ownerDigest }),
        { mode: 0o600 },
      );

      await expect(withSnapshotStoreLease(root, 'read', async () => 'healed-valid-retire')).resolves.toBe('healed-valid-retire');
      expect(await fs.readdir(dir)).toEqual([]);

      await fs.mkdir(lock, { mode: 0o700 });
      await fs.writeFile(path.join(lock, 'owner.json'), ownerBytes, { mode: 0o600 });
      await fs.writeFile(path.join(lock, 'retire.json'), '', { mode: 0o600 });

      await expect(withSnapshotStoreLease(root, 'capture', async () => 'healed-torn-retire')).resolves.toBe('healed-torn-retire');
      expect(await fs.readdir(dir)).toEqual([]);
    });
  });

  describe('#15.3 originalOwner atomic flush retry & observer race prevention', () => {
    let dataDir: string;
    let ownerDir: string;
    const prevDataDir = process.env.FLUJO_DATA_DIR;
    const prevOwnerFile = process.env.FLUJO_OWNER_AUTH_FILE;

    beforeEach(async () => {
      dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-swarm-origowner-'));
      ownerDir = await fs.mkdtemp(path.join(privateTempParent(), 'flujo-swarm-origpolicy-'));
      process.env.FLUJO_DATA_DIR = dataDir;
      await ensureWorkspaceDirs();
    });

    afterEach(async () => {
      lockServer();
      if (prevDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
      else process.env.FLUJO_DATA_DIR = prevDataDir;
      if (prevOwnerFile === undefined) delete process.env.FLUJO_OWNER_AUTH_FILE;
      else process.env.FLUJO_OWNER_AUTH_FILE = prevOwnerFile;
      await fs.rm(dataDir, { recursive: true, force: true });
      await fs.rm(ownerDir, { recursive: true, force: true });
    });

    it('retries transient EPERM in flushOriginalOwnerBook and serializes concurrent readOriginalOwnerBook calls', async () => {
      const realRename = fs.rename.bind(fs);
      let epermCount = 0;
      jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (String(to) === originalOwnerFilename() && epermCount < 2) {
          epermCount += 1;
          throw makeErrno('EPERM', 'Windows concurrent reader holding book.json');
        }
        return realRename(from, to);
      });

      await mutateOriginalOwnerBook(async book => {
        book.enrollments.push({
          id: 'enr-1',
          workspace: getCurrentWorkspace(),
          ownerId: 'owner-1',
          personaId: 'persona-1',
          taskId: 'task-1',
          accountId: 'acc-1',
          modelId: 'model-1',
          workerAuthorizationDigest: 'a'.repeat(64),
          budget: { maxModelSteps: null, maxOutputTokens: null },
          allowedTools: [],
          commands: [],
          state: 'active',
          approval: { ownerId: 'owner-1', credentialId: 'cred-1', policyRevision: 'b'.repeat(64) },
          createdAt: 1,
          updatedAt: 1,
        });
      });
      expect(epermCount).toBe(2);

      const concurrentOps = await Promise.all([
        readOriginalOwnerBook(),
        mutateOriginalOwnerBook(async book => {
          book.enrollments[0].updatedAt = 2;
        }),
        readOriginalOwnerBook(),
      ]);
      expect(concurrentOps[0].enrollments).toHaveLength(1);
      expect(concurrentOps[2].enrollments[0].updatedAt).toBe(2);
    });

    it('stops observer before settle and survives transient book rename EPERM without marking completed steps unknown', async () => {
      // Spin up a local loopback OpenAI-compatible server (allowed by sender.ts endpoint check)
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }],
            usage: { prompt_tokens: 5, completion_tokens: 7 },
          }),
        );
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;

      try {
        const expiresAt = Date.now() + 120_000;
        const issued = issueOwnerCredential(['control:admin', 'secrets:read'], expiresAt);
        const ownerId = 'owner-1';
        const policy = ownerPolicySchema.parse({ schemaVersion: 1, ownerId, credentials: [issued.record] });
        const ownerFile = path.join(ownerDir, 'owner-policy.json');
        await fs.writeFile(ownerFile, JSON.stringify(policy), { mode: 0o600 });
        process.env.FLUJO_OWNER_AUTH_FILE = ownerFile;

        const model: Model = {
          id: 'oo-model',
          name: 'gpt-4o-mini',
          adapter: 'openai',
          provider: 'openai',
          ApiKey: '',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          ownerCredentialBinding: { ownerId, credentialId: 'acc-1' },
        };
        const added = await modelService.addModel(model);
        expect(added.success).toBe(true);

        const encryptedKey = await encryptWithPassword('sk-test-owner-secret');
        expect(encryptedKey).toBeTruthy();

        const approval = {
          ownerId,
          credentialId: issued.record.id,
          policyRevision: ownerPolicyRevision(policy),
        };
        await mutateOriginalOwnerBook(async book => {
          book.accounts.push({
            id: 'acc-1',
            ownerId,
            modelId: model.id,
            kind: 'openai',
            modelDigest: ownerDigest(accountModelPlan(model)),
            credential: `encrypted:${encryptedKey}`,
            routingHeaders: {},
            state: 'active',
            approval,
            createdAt: 1,
            updatedAt: 1,
          });
          book.enrollments.push({
            id: 'enr-1',
            workspace: getCurrentWorkspace(),
            ownerId,
            personaId: 'persona-1',
            taskId: 'task-1',
            accountId: 'acc-1',
            modelId: model.id,
            workerAuthorizationDigest: ownerDigest('worker-auth'),
            budget: { maxModelSteps: null, maxOutputTokens: null },
            allowedTools: [],
            commands: [],
            state: 'active',
            approval,
            createdAt: 1,
            updatedAt: 1,
          });
        });

        const snapshotBook: OriginalOwnerBook = await readOriginalOwnerBook();
        const control = new AbortController();
        const binding: OriginalOwnerBinding = Object.freeze({
          workspace: getCurrentWorkspace(),
          ownerId,
          enrollmentId: 'enr-1',
          accountId: 'acc-1',
          modelId: model.id,
          modelDigest: ownerDigest(accountModelPlan(model)),
          originalRunId: 'orig-run-1',
          leaseId: 'lease-1',
          leaseEpoch: ownerDigest('epoch-1'),
          personaId: 'persona-1',
          taskId: 'task-1',
          goalId: 'goal-1',
          round: 0,
          activityId: 'act-1',
          dispatchId: 'disp-1',
          revisionId: 'rev-1',
          conversationId: 'conv-1',
          runId: 'run-1',
          flowId: 'flow-1',
          planDigest: ownerDigest('plan'),
          enrollmentDigest: ownerDigest(snapshotBook.enrollments[0]),
          accountDigest: ownerDigest(snapshotBook.accounts[0]),
        });
        const authority: OriginalOwnerAuthority = Object.freeze({
          binding,
          signal: control.signal,
          assertCurrent: async () => undefined,
          assertRunPlan: async () => undefined,
          assertModelPlan: async () => undefined,
          commitWhileCurrent: async <T>(task: (current: OriginalOwnerBinding) => Promise<T>) => task(binding),
        });
        jest.mocked(assertOriginalOwnerAuthority).mockImplementation((candidate: unknown) => {
          if (candidate !== authority) throw new Error('unexpected authority');
        });

        const boundModel = {
          id: model.id,
          name: model.name,
          adapter: model.adapter,
          provider: model.provider,
          baseUrl: model.baseUrl,
          ownerCredentialBinding: { ...model.ownerCredentialBinding! },
        };
        const step0 = await issueOriginalOwnerModelStep(authority, boundModel, { nodeId: 'process', ordinal: 0 });

        // Inject transient Windows EPERM on book.json rename during post-response settle()
        const realRename = fs.rename.bind(fs);
        let renameCount = 0;
        let settleEpermInjected = false;
        jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
          if (String(to) === originalOwnerFilename()) {
            renameCount += 1;
            // First rename is 'sending' before fetch; second rename is post-response settle('completed')
            if (renameCount >= 2 && !settleEpermInjected) {
              settleEpermInjected = true;
              throw makeErrno('EPERM', 'simulated Windows reader holding book.json during settle');
            }
          }
          return realRename(from, to);
        });

        const bodyBytes = new TextEncoder().encode(JSON.stringify({
          model: model.name,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 32,
        }));
        const headers: [string, string][] = [['content-type', 'application/json']];
        const response = await dispatchOriginalOwnerModelRequest(step0, {
          version: 2,
          operation: 'chat.completions.create',
          model: boundModel,
          method: 'POST',
          url: `${model.baseUrl}/chat/completions`,
          body: bodyBytes,
          headers,
          bodySha256: bytesDigest(bodyBytes),
          headersSha256: bytesDigest(JSON.stringify(headers)),
          routingHeaderSha256: { openaiOrganization: null, openaiProject: null, httpReferer: null, xTitle: null },
        });
        await response.json();

        expect(settleEpermInjected).toBe(true);
        const updatedBook = await readOriginalOwnerBook();
        expect(updatedBook.steps[0].state).toBe('completed');

        // Issuing the next step on the enrollment must succeed (not bricked in 'unknown')
        const step1 = await issueOriginalOwnerModelStep(authority, boundModel, { nodeId: 'process', ordinal: 1 });
        expect(step1).toBeDefined();
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  });

  describe('#15.4 withPrivateApprovalLedgerLock handle close order, unlink retry, and stale-lock healing', () => {
    let dir: string;
    let ledger: string;
    let lockFile: string;

    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(privateTempParent(), 'flujo-swarm-privlock-'));
      ledger = path.join(dir, 'trusted-host.json');
      lockFile = `${ledger}.writer-lock`;
      await fs.writeFile(
        ledger,
        JSON.stringify({ schemaVersion: 1, ownerId: 'owner-1', approvals: [] }),
        { mode: 0o600 },
      );
    });

    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it('closes the lock FileHandle before unlinking and retries transient EPERM on unlink', async () => {
      const events: string[] = [];
      const realOpen = fs.open.bind(fs);
      const realUnlink = fs.unlink.bind(fs);
      let unlinkFailures = 0;

      jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
        const handle = await realOpen(...args);
        if (String(args[0]) === lockFile) {
          const realClose = handle.close.bind(handle);
          jest.spyOn(handle, 'close').mockImplementation(async () => {
            events.push('close');
            return realClose();
          });
        }
        return handle;
      });
      jest.spyOn(fs, 'unlink').mockImplementation(async target => {
        if (String(target) === lockFile) {
          events.push('unlink');
          if (unlinkFailures < 1) {
            unlinkFailures += 1;
            throw makeErrno('EPERM', 'transient antivirus scan on writer-lock');
          }
        }
        return realUnlink(target);
      });

      const observedRecord = await withPrivateApprovalLedgerLock(
        ledger,
        new AbortController().signal,
        async () => JSON.parse(await fs.readFile(lockFile, 'utf8')) as Record<string, unknown>,
      );

      expect(observedRecord).toMatchObject({
        schemaVersion: 1,
        pid: process.pid,
      });
      expect(typeof observedRecord.createdAtMs).toBe('number');
      expect(events[0]).toBe('close');
      expect(events.filter(e => e === 'unlink').length).toBe(2);
      expect(fsSync.existsSync(lockFile)).toBe(false);
    }, 30_000);

    it('self-heals stale .writer-lock files from dead PIDs and expired leases while respecting live leases', async () => {
      await fs.writeFile(
        lockFile,
        JSON.stringify({
          schemaVersion: 1,
          nonce: randomUUID(),
          pid: 99999999,
          createdAtMs: Date.now(),
          identity: { pid: 99999999, processInstanceId: 'dead-approval-writer' },
        }),
        { mode: 0o600 },
      );

      const deadHealed = await withPrivateApprovalLedgerLock(
        ledger,
        new AbortController().signal,
        async () => 'healed-dead-owner',
      );
      expect(deadHealed).toBe('healed-dead-owner');
      expect(fsSync.existsSync(lockFile)).toBe(false);

      await fs.writeFile(
        lockFile,
        JSON.stringify({
          schemaVersion: 1,
          nonce: randomUUID(),
          pid: process.pid,
          createdAtMs: Date.now() - 5_000,
        }),
        { mode: 0o600 },
      );
      const expiredHealed = await withPrivateApprovalLedgerLock(
        ledger,
        new AbortController().signal,
        async () => 'healed-expired-lease',
        { leaseTimeoutMs: 1_000, waitTimeoutMs: 2_000 },
      );
      expect(expiredHealed).toBe('healed-expired-lease');
      expect(fsSync.existsSync(lockFile)).toBe(false);

      await fs.writeFile(
        lockFile,
        JSON.stringify({
          schemaVersion: 1,
          nonce: randomUUID(),
          pid: process.pid,
          createdAtMs: Date.now(),
        }),
        { mode: 0o600 },
      );
      await expect(
        withPrivateApprovalLedgerLock(
          ledger,
          new AbortController().signal,
          async () => 'should-not-run',
          { leaseTimeoutMs: 60_000, waitTimeoutMs: 120 },
        ),
      ).rejects.toThrow('Private approval writer unavailable.');
    }, 30_000);

    it('preserves strict mutual exclusion under concurrent in-process contention and only marks retiredNonces after unlink exhaustion', async () => {
      const realUnlink = fs.unlink.bind(fs);
      let transientCleanupFaults = 0;
      const unlinkSpy = jest.spyOn(fs, 'unlink').mockImplementation(async target => {
        if (String(target) === lockFile && transientCleanupFaults < 2) {
          transientCleanupFaults += 1;
          throw makeErrno('EPERM', 'contended cleanup retry while peers spin on EEXIST');
        }
        return realUnlink(target);
      });

      let activeWriters = 0;
      let maxActiveWriters = 0;
      const order: number[] = [];

      const results = await Promise.all(
        [1, 2, 3, 4].map(id =>
          withPrivateApprovalLedgerLock(
            ledger,
            new AbortController().signal,
            async () => {
              activeWriters += 1;
              maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
              await new Promise<void>(resolve => setImmediate(resolve));
              order.push(id);
              activeWriters -= 1;
              return `writer-${id}`;
            },
            { waitTimeoutMs: 15_000, leaseTimeoutMs: 60_000 },
          ),
        ),
      );

      expect(results).toEqual(['writer-1', 'writer-2', 'writer-3', 'writer-4']);
      expect(maxActiveWriters).toBe(1);
      expect(order).toHaveLength(4);
      expect(fsSync.existsSync(lockFile)).toBe(false);
      unlinkSpy.mockRestore();

      // Now verify retiredNonces fallback: persistent unlink failure leaves lockFile,
      // marks its nonce in retiredNonces, and the next caller reclaims it and clears retiredNonces.
      const failUnlink = jest.spyOn(fs, 'unlink').mockImplementation(async target => {
        if (String(target) === lockFile) {
          throw makeErrno('EIO', 'persistent unlink failure');
        }
        return realUnlink(target);
      });

      await expect(
        withPrivateApprovalLedgerLock(ledger, new AbortController().signal, async () => 'ran-before-unlink-fail'),
      ).rejects.toMatchObject({ code: 'EIO' });
      expect(fsSync.existsSync(lockFile)).toBe(true);
      expect((globalThis.__flujoPrivateApprovalRetiredNonces?.size ?? 0)).toBe(1);
      failUnlink.mockRestore();

      const recovered = await withPrivateApprovalLedgerLock(
        ledger,
        new AbortController().signal,
        async () => 'reclaimed-failed-unlink',
        { leaseTimeoutMs: 60_000, waitTimeoutMs: 5_000 },
      );
      expect(recovered).toBe('reclaimed-failed-unlink');
      expect((globalThis.__flujoPrivateApprovalRetiredNonces?.size ?? 0)).toBe(0);
      expect(fsSync.existsSync(lockFile)).toBe(false);
    }, 45_000);
  });

  describe('#15.5 kvStore transient read retry, cache-poisoning prevention, and workspace eviction', () => {
    let dataDir: string;
    let kvDir: string;
    let prevKvDir: string;
    const prevDataDir = process.env.FLUJO_DATA_DIR;

    beforeEach(async () => {
      dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-swarm-kv-'));
      process.env.FLUJO_DATA_DIR = dataDir;
      kvDir = path.join(dataDir, 'standalone-kv');
      prevKvDir = _setKvStoreDirForTests(kvDir);
      _clearKvStoreSettingsCache();
    });

    afterEach(async () => {
      _setKvStoreDirForTests(prevKvDir);
      _clearKvStoreSettingsCache();
      if (prevDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
      else process.env.FLUJO_DATA_DIR = prevDataDir;
      await fs.rm(dataDir, { recursive: true, force: true });
    });

    it('retries transient EPERM on cold index read and never poisons cache with [] on persistent non-ENOENT error', async () => {
      await kvSet('global', 'existingKey', 'precious-value');
      _setKvStoreDirForTests(kvDir);

      const indexFile = path.join(kvDir, 'global', 'index.json');
      const realReadFile = fs.readFile.bind(fs);

      let transientFails = 0;
      const readSpy = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (String(args[0]) === indexFile && transientFails < 2) {
          transientFails += 1;
          throw makeErrno('EPERM', 'transient Windows lock on kv index');
        }
        return realReadFile(...args);
      }) as typeof fs.readFile);

      expect(await kvGet('global', 'existingKey')).toBe('precious-value');
      expect(transientFails).toBe(2);
      readSpy.mockRestore();

      _setKvStoreDirForTests(kvDir);
      const persistentSpy = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (String(args[0]) === indexFile) {
          throw makeErrno('EIO', 'disk read error');
        }
        return realReadFile(...args);
      }) as typeof fs.readFile);

      await expect(kvGet('global', 'existingKey')).rejects.toMatchObject({ code: 'EIO' });
      persistentSpy.mockRestore();

      await kvSet('global', 'secondKey', 'second-value');
      expect(await kvGet('global', 'existingKey')).toBe('precious-value');
      expect(await kvGet('global', 'secondKey')).toBe('second-value');

      const onDisk = JSON.parse(await fs.readFile(indexFile, 'utf8')) as Array<{ name: string; value: string }>;
      expect(onDisk.map(e => e.name).sort()).toEqual(['existingKey', 'secondKey']);
    });

    it('does not update in-memory indexCache when writeFileAtomic fails during kvSet', async () => {
      await kvSet('atomic', 'k1', 'v1');
      const indexFile = path.join(kvDir, 'atomic', 'index.json');
      const realOpen = fs.open.bind(fs);
      const openSpy = jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
        if (String(args[0]).startsWith(`${indexFile}.tmp.`)) {
          throw makeErrno('ENOSPC', 'disk full');
        }
        return realOpen(...args);
      });

      await expect(kvSet('atomic', 'k2', 'v2')).rejects.toMatchObject({ code: 'ENOSPC' });
      openSpy.mockRestore();

      expect(await kvGet('atomic', 'k1')).toBe('v1');
      expect(await kvGet('atomic', 'k2')).toBeUndefined();
    });

    it('evicts cached KV entries across workspace rename and workspace deletion/re-creation', async () => {
      _setKvStoreDirForTests(undefined);
      await ensureWorkspaceDirs('default-workspace');
      await createWorkspace('alpha');

      await runWithWorkspace('alpha', async () => {
        await kvSet('global', 'secret', 'alice-private-data');
        expect(await kvGet('global', 'secret')).toBe('alice-private-data');
      });

      await renameWorkspace('alpha', 'alpha-renamed');
      await createWorkspace('alpha');

      await runWithWorkspace('alpha', async () => {
        expect(await kvGet('global', 'secret')).toBeUndefined();
      });
      await runWithWorkspace('alpha-renamed', async () => {
        expect(await kvGet('global', 'secret')).toBe('alice-private-data');
      });

      await removeWorkspace('alpha-renamed', async () => undefined);
      await createWorkspace('alpha-renamed');
      await runWithWorkspace('alpha-renamed', async () => {
        expect(await kvGet('global', 'secret')).toBeUndefined();
        await kvSet('global', 'temp', 'to-delete');
      });

      await deleteWorkspace('alpha-renamed');
      evictKvStoreWorkspaceCache('alpha');
    });
  });

  describe('#15.6 Windows 8.3 short-path expansion tolerance & strict symlink/junction rejection', () => {
    let outerDir: string;
    const prevDataDir = process.env.FLUJO_DATA_DIR;
    const prevWorkerMode = process.env.FLUJO_WORKER_MODE;
    const prevAppRoot = process.env.FLUJO_APP_ROOT;
    const prevOwnerFile = process.env.FLUJO_OWNER_AUTH_FILE;
    const prevTrustedFile = process.env.FLUJO_MCP_TRUSTED_HOST_FILE;

    beforeEach(async () => {
      outerDir = await fs.mkdtemp(path.join(privateTempParent(), 'flujo-swarm-8dot3-'));
    });

    afterEach(async () => {
      lockServer();
      if (prevDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
      else process.env.FLUJO_DATA_DIR = prevDataDir;
      if (prevWorkerMode === undefined) delete process.env.FLUJO_WORKER_MODE;
      else process.env.FLUJO_WORKER_MODE = prevWorkerMode;
      if (prevAppRoot === undefined) delete process.env.FLUJO_APP_ROOT;
      else process.env.FLUJO_APP_ROOT = prevAppRoot;
      if (prevOwnerFile === undefined) delete process.env.FLUJO_OWNER_AUTH_FILE;
      else process.env.FLUJO_OWNER_AUTH_FILE = prevOwnerFile;
      if (prevTrustedFile === undefined) delete process.env.FLUJO_MCP_TRUSTED_HOST_FILE;
      else process.env.FLUJO_MCP_TRUSTED_HOST_FILE = prevTrustedFile;
      await fs.rm(outerDir, { recursive: true, force: true });
    });

    it('accepts link-free paths when fs.promises.realpath expands 8.3 short segments across worker unlock, native tools, original-owner store, and bundled consent', async () => {
      const longCandidate = path.join(outerDir, 'Mario Meyer Long Profile');
      await fs.mkdir(longCandidate, { recursive: true, mode: 0o700 });
      const osShort = tryResolveWindowsShortPath(longCandidate);

      // Use genuine OS 8.3 short path when NTFS 8.3 creation is enabled on this volume;
      // otherwise simulate GetFinalPathNameByHandleW 8.3 expansion on fs.promises.realpath.
      const baseSegment = osShort ?? path.join(outerDir, 'MARIOM~1');
      const expandedSegment = osShort ? longCandidate : path.join(outerDir, 'Mario Meyer Simulated');
      await fs.mkdir(baseSegment, { recursive: true, mode: 0o700 });

      const dataRoot = path.join(baseSegment, 'data');
      const toolRoot = path.join(baseSegment, 'project');
      const consentRoot = path.join(baseSegment, 'consent');
      await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
      await fs.mkdir(toolRoot, { recursive: true, mode: 0o700 });
      await fs.mkdir(consentRoot, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(toolRoot, 'hello.txt'), 'world', 'utf8');

      process.env.FLUJO_DATA_DIR = dataRoot;
      await ensureWorkspaceDirs();

      let rpSpy: jest.SpyInstance | undefined;
      if (!osShort) {
        const realPromisesRealpath = fs.realpath.bind(fs);
        const expandIfTargeted = (p: string): string => {
          // Simulate Windows 8.3 expansion on the four audited targets while keeping
          // physical directories openable on filesystems where simulated long dir does not alias baseSegment.
          if (
            p === toolRoot
            || p.startsWith(`${toolRoot}${path.sep}`)
            || p === consentRoot
            || p === getWorkspaceDataDir()
            || p === getWorkspaceDir()
            || p === dataRoot
          ) {
            return `${expandedSegment}${p.slice(baseSegment.length)}`;
          }
          return p;
        };
        rpSpy = jest.spyOn(fs, 'realpath').mockImplementation((async (target: fsSync.PathLike) => {
          const resolved = await realPromisesRealpath(target);
          return expandIfTargeted(String(resolved));
        }) as typeof fs.realpath);
      }

      // 1. Original-Owner nativeToolEffects under 8.3 short path
      const effect = await prepareNativeToolEffect(
        { allowedTools: ['worker_read_file'], commands: [], directory: toolRoot },
        'worker_read_file',
        { path: 'hello.txt' },
        new AbortController().signal,
      );
      const readRes = await effect.start();
      expect(readRes.content[0].text).toBe('world');

      // 2. Original-Owner store write + read round-trip under 8.3 short path
      await mutateOriginalOwnerBook(async book => {
        book.enrollments.push({
          id: 'enr-8dot3',
          workspace: getCurrentWorkspace(),
          ownerId: 'owner-8dot3',
          personaId: 'persona-8dot3',
          taskId: 'task-8dot3',
          accountId: 'acc-8dot3',
          modelId: 'model-8dot3',
          workerAuthorizationDigest: 'c'.repeat(64),
          budget: { maxModelSteps: null, maxOutputTokens: null },
          allowedTools: [],
          commands: [],
          state: 'active',
          approval: { ownerId: 'owner-8dot3', credentialId: 'cred-8dot3', policyRevision: 'd'.repeat(64) },
          createdAt: 1,
          updatedAt: 1,
        });
      });
      const loadedBook = await readOriginalOwnerBook();
      expect(loadedBook.enrollments[0]?.id).toBe('enr-8dot3');

      // 3. Worker encryption transfer unlock & subsequent decrypt under 8.3 short path
      const ring = newKeyring();
      const metadata = await wrapKeyring(ring, 'user', 'operator-secret-pass', 'operator-file');
      await saveItem(StorageKey.ENCRYPTION_KEY, metadata);
      process.env.FLUJO_WORKER_MODE = '1';
      await unlockValidatedWorkerTransfer(serializeKeyring(ring, metadataRevision(metadata)), {
        workspace: getCurrentWorkspace(),
        root: getWorkspaceDataDir(),
      });
      expect(keyId(ring)).toBe(metadata.key_id);
      const sealed = await encryptWithPassword('worker-8dot3-secret');
      expect(sealed).toBeTruthy();
      expect(await decryptWithPassword(sealed!)).toBe('worker-8dot3-secret');
      delete process.env.FLUJO_WORKER_MODE;
      lockServer();

      // 4. Bundled MCP host-consent initial ledger seed under 8.3 short parent path
      const appDir = path.join(outerDir, 'app');
      const descriptor = SHIPPED_MCP_SERVERS.find(item => item.packageDirectory === 'filesystem')!;
      const writeApp = async (rel: string, content: string) => {
        const full = path.join(appDir, rel);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, content);
      };
      await writeApp('package.json', '{"name":"flujo-ai","version":"1.0.0"}');
      await writeApp('mcp-servers/filesystem/package.json', JSON.stringify({ name: descriptor.packageId, version: '1.0.0', type: 'module' }));
      await writeApp('mcp-servers/filesystem/src/index.ts', '// fixture');
      await writeApp('mcp-servers/filesystem/dist/index.js', 'export const ok = 1;');
      process.env.FLUJO_APP_ROOT = appDir;
      await ensureShippedWorkspacePackages(getWorkspaceDir(getCurrentWorkspace()), appDir, ['filesystem']);
      const serverCfg = createShippedServerConfig(descriptor);
      await replaceServerConfigs(new Map([[serverCfg.name, serverCfg]]));

      const expiresAt = Date.now() + 120_000;
      const issued = issueOwnerCredential(['control:admin', 'mcp:access', 'secrets:read'], expiresAt);
      const ownerId = 'owner-8dot3';
      const ownerFile = path.join(consentRoot, 'owner.json');
      const unseededApprovalFile = path.join(consentRoot, 'trusted-host-unseeded.json');
      await fs.writeFile(
        ownerFile,
        JSON.stringify(ownerPolicySchema.parse({ schemaVersion: 1, ownerId, credentials: [issued.record] })),
        { mode: 0o600 },
      );
      process.env.FLUJO_OWNER_AUTH_FILE = ownerFile;
      process.env.FLUJO_MCP_TRUSTED_HOST_FILE = unseededApprovalFile;

      const preview = await previewBundledHostConsent(serverCfg.name, { runtimeHome: 'host' });
      const req = new Request(`http://localhost:4200/api/mcp/servers/${encodeURIComponent(serverCfg.name)}/host-consent`, {
        method: 'POST',
        headers: { host: 'localhost:4200', authorization: `Bearer ${issued.token}` },
      });
      const approved = await approveBundledHostConsent(req, serverCfg.name, {
        runtimeHome: 'host',
        reviewedDigest: preview.policyDigest,
        expiresAt,
      });
      expect(approved.policyDigest).toBe(preview.policyDigest);
      rpSpy?.mockRestore();
    }, 60_000);

    it('strictly rejects actual symlinks and Windows junctions across all four security/storage boundaries', async () => {
      const linkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';
      const realDir = path.join(outerDir, 'real-target');
      const linkedDir = path.join(outerDir, 'linked-alias');
      await fs.mkdir(realDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(realDir, 'secret.txt'), 'nope', 'utf8');
      await fs.symlink(realDir, linkedDir, linkType);

      // 1. nativeToolEffects rejects symlink/junction root
      await expect(
        prepareNativeToolEffect(
          { allowedTools: ['worker_read_file'], commands: [], directory: linkedDir },
          'worker_read_file',
          { path: 'secret.txt' },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'original_owner_tool_effect_refused' });

      // 2. originalOwner store rejects symlink/junction inside workspace db/native-session-origins
      const realData = path.join(outerDir, 'real-data');
      await fs.mkdir(realData, { recursive: true, mode: 0o700 });
      process.env.FLUJO_DATA_DIR = realData;
      await ensureWorkspaceDirs();
      const linkedOrigins = path.join(getWorkspaceDir('default-workspace'), 'db', 'native-session-origins');
      await fs.symlink(realDir, linkedOrigins, linkType);
      await expect(mutateOriginalOwnerBook(async () => undefined)).rejects.toMatchObject({
        code: 'original_owner_path_changed',
      });
      await expect(readOriginalOwnerBook()).rejects.toMatchObject({
        code: 'original_owner_path_changed',
      });
      await fs.rm(linkedOrigins, { recursive: true, force: true });

      // 3. secure.ts unlockValidatedWorkerTransfer rejects symlink/junction workspace root
      const ring = newKeyring();
      const metadata = await wrapKeyring(ring, 'user', 'operator-secret', 'operator-file');
      await saveItem(StorageKey.ENCRYPTION_KEY, metadata);
      const linkedData = path.join(outerDir, 'linked-data');
      await fs.symlink(realData, linkedData, linkType);
      process.env.FLUJO_DATA_DIR = linkedData;
      process.env.FLUJO_WORKER_MODE = '1';
      await expect(
        unlockValidatedWorkerTransfer(serializeKeyring(ring, metadataRevision(metadata)), {
          workspace: getCurrentWorkspace(),
          root: getWorkspaceDataDir(),
        }),
      ).rejects.toThrow();
      delete process.env.FLUJO_WORKER_MODE;

      // 4. bundledMcpConsent rejects symlink/junction parent directory during ledger seed
      process.env.FLUJO_DATA_DIR = realData;
      const expiresAt = Date.now() + 120_000;
      const issued = issueOwnerCredential(['control:admin', 'mcp:access', 'secrets:read'], expiresAt);
      const ownerFile = path.join(realDir, 'owner.json');
      await fs.writeFile(
        ownerFile,
        JSON.stringify(ownerPolicySchema.parse({ schemaVersion: 1, ownerId: 'owner-link', credentials: [issued.record] })),
        { mode: 0o600 },
      );
      process.env.FLUJO_OWNER_AUTH_FILE = ownerFile;
      process.env.FLUJO_MCP_TRUSTED_HOST_FILE = path.join(linkedDir, 'unseeded-via-link.json');
      const req = new Request('http://localhost:4200/api/mcp/servers/filesystem/host-consent', {
        method: 'POST',
        headers: { host: 'localhost:4200', authorization: `Bearer ${issued.token}` },
      });
      await expect(
        approveBundledHostConsent(req, 'filesystem', {
          runtimeHome: 'host',
          reviewedDigest: 'a'.repeat(64),
          expiresAt,
        }),
      ).rejects.toThrow();
    }, 30_000);
  });
});
