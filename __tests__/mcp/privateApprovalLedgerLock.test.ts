import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withPrivateApprovalLedgerLock } from '@/backend/services/security/privateApprovalLedgerLock';
import { waitUntil } from '../helpers/waitFor';
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';

let fixture: ReturnType<typeof installTrustedHostProfile>;
let ledger: string;
const signal = new AbortController().signal;
const lockIsSought = () => {
  const list = jest.spyOn(fs.promises, 'readdir');
  return () => waitUntil(() => list.mock.calls.some(([directory]) => String(directory) === fs.realpathSync.native(path.dirname(ledger))),
    { waitingFor: 'the second writer to look for the lock' });
};
const locks = () => fs.readdirSync(path.dirname(ledger)).filter(name => name.includes('.lock'));

beforeEach(() => {
  fixture = installTrustedHostProfile();
  ledger = process.env.FLUJO_MCP_TRUSTED_HOST_FILE!;
});
afterEach(() => {
  jest.restoreAllMocks();
  fixture.restore();
});

test('approvals go on after FLUJO crashed while it wrote the approval list', async () => {
  const crashed = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  const owner = { ownerId: randomUUID(), processInstanceId: randomUUID(), pid: crashed, workspace: 'default', acquiredAt: 1 };
  fs.writeFileSync(path.join(path.dirname(ledger), `.${path.basename(ledger)}.lock`), JSON.stringify(owner), { mode: 0o600 });
  await expect(withPrivateApprovalLedgerLock(ledger, signal, async () => 'approved')).resolves.toBe('approved');
  expect(locks()).toEqual([]);
});

test('approvals go on after an older version crashed and left its lock file', async () => {
  fs.writeFileSync(`${ledger}.writer-lock`, JSON.stringify({ schemaVersion: 1, nonce: randomUUID() }), { mode: 0o600 });
  await expect(withPrivateApprovalLedgerLock(ledger, signal, async () => 'approved')).resolves.toBe('approved');
});

test('two writers take turns and leave no lock behind', async () => {
  const order: string[] = [];
  let finishFirst!: () => void;
  let firstStarted!: () => void;
  const started = new Promise<void>(resolve => { firstStarted = resolve; });
  const mayFinish = new Promise<void>(resolve => { finishFirst = resolve; });
  const first = withPrivateApprovalLedgerLock(ledger, signal, async () => {
    order.push('first starts'); firstStarted(); await mayFinish; order.push('first ends');
  });
  await started;
  const secondWaits = lockIsSought();
  const second = withPrivateApprovalLedgerLock(ledger, signal, async () => { order.push('second starts'); });
  await secondWaits();
  finishFirst();
  await Promise.all([first, second]);
  expect(order).toEqual(['first starts', 'first ends', 'second starts']);
  expect(locks()).toEqual([]);
});

test('a request that ended while it waited stops waiting at once and changes nothing', async () => {
  const request = new AbortController(), action = jest.fn(async () => undefined);
  let finishFirst!: () => void;
  const mayFinish = new Promise<void>(resolve => { finishFirst = resolve; });
  let firstStarted!: () => void;
  const started = new Promise<void>(resolve => { firstStarted = resolve; });
  const first = withPrivateApprovalLedgerLock(ledger, signal, async () => { firstStarted(); await mayFinish; });
  await started;
  const secondWaits = lockIsSought();
  const waiting = expect(withPrivateApprovalLedgerLock(ledger, request.signal, action)).rejects.toThrow();
  await secondWaits();
  request.abort();
  await waiting;
  finishFirst();
  await first;
  expect(action).not.toHaveBeenCalled();
});
