/**
 * A real RunPod machine's life on its own disk (#1885, #1894): make it, see FLUJO answer at its address, put it to
 * sleep, wake it with its data still there, and remove it. Costs money, so it runs only when asked:
 *
 *   FLUJO_RUNPOD_LIVE_KEY_FILE=<file with a RunPod key> FLUJO_RUNPOD_LIVE_MAX_USD=0.10 \
 *     node node_modules/jest/bin/jest.js __tests__/fleet/machines/runpodLive.test.ts --selectProjects node
 *
 * The key is read from the file and never printed. Spending is watched with the pod's own hourly rate; the check
 * stops and removes everything before it reaches the cap, and removes everything it made whatever happens.
 * `FLUJO_RUNPOD_LIVE_REPORT=<file>` also writes the steps as JSON.
 */
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import type { FleetMachineState, FleetProviderMachineRef } from '@/shared/types/fleet';
import { isFleetError } from '@/backend/services/fleet/errors';
import { runpodAdapter, RUNPOD_API } from '@/backend/services/fleet/providers/runpod';
import type { ProviderAccount } from '@/backend/services/fleet/providers/types';
import { waitFor as pollPause } from '@/backend/services/fleet/providers/request';

const keyFile = process.env.FLUJO_RUNPOD_LIVE_KEY_FILE;
const maxUsd = Number(process.env.FLUJO_RUNPOD_LIVE_MAX_USD ?? 0.1);
const IMAGE = process.env.FLUJO_RUNPOD_LIVE_IMAGE ?? 'ghcr.io/mario-andreschak/flujo:3.50.3';
const GPUS = (process.env.FLUJO_RUNPOD_LIVE_GPUS ?? 'NVIDIA RTX 2000 Ada Generation,NVIDIA RTX A4000,NVIDIA RTX A4500').split(',');
const MARKER = '/workspace/flujo-fleet-live-marker';
/** A RunPod API key and nothing else, so the file can only ever add that key to calls to RunPod's own API. */
const RUNPOD_KEY_SHAPE = /^[A-Za-z0-9_-]{16,256}$/;

interface Step { step: string; ok: boolean; at: string; detail?: string }

(keyFile ? describe : describe.skip)('a real RunPod machine on its own disk', () => {
  jest.setTimeout(45 * 60_000);

  it('is made, answers, sleeps, wakes with its data and is removed within the spending cap', async () => {
    const key = (await fs.readFile(keyFile as string, 'utf8')).trim();
    if (!RUNPOD_KEY_SHAPE.test(key)) throw new Error('The key file does not hold one RunPod API key (letters, digits, "_" and "-" only).');
    const account: ProviderAccount = { accountId: 'live', provider: 'runpod', secret: { apiKey: key } };
    const steps: Step[] = [];
    const note = (step: string, ok: boolean, detail?: string) => {
      steps.push({ step, ok, at: new Date().toISOString(), ...(detail ? { detail } : {}) });
      process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${step}${detail ? `: ${detail}` : ''}\n`);
    };
    const api = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(`${RUNPOD_API}${path}`, {
        ...init, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(init.headers ?? {}) }, signal: AbortSignal.timeout(40_000),
      });
      const text = await response.text();
      try { return { status: response.status, json: JSON.parse(text) as Record<string, unknown> }; } catch { return { status: response.status, json: { text } as Record<string, unknown> }; }
    };
    const balance = async () => Number((await api('/v2/billing/balance')).json.balanceAmount);

    const before = await balance();
    note('balance before', Number.isFinite(before), `$${before.toFixed(4)}`);
    const machineKeys: string[] = [];
    let machineKey = '';
    let ref: FleetProviderMachineRef | undefined;
    let ratePerHour = 0;
    let billedSince = 0;
    let billedMs = 0;
    const spent = () => (ratePerHour * (billedMs + (billedSince ? Date.now() - billedSince : 0))) / 3_600_000;
    const assertBudget = (doing: string) => {
      if (spent() > maxUsd * 0.8) throw new Error(`Stopping before ${doing}: about $${spent().toFixed(3)} of the $${maxUsd} cap is used.`);
    };
    const waitState = async (want: FleetMachineState, minutes: number): Promise<void> => {
      const until = Date.now() + minutes * 60_000;
      for (;;) {
        const status = await runpodAdapter.status(account, ref as FleetProviderMachineRef);
        if (typeof status.cost?.perHourUsd === 'number' && status.cost.perHourUsd > 0) ratePerHour = status.cost.perHourUsd;
        if (status.state === want) return;
        if (status.state === 'failed') throw new Error(`RunPod says the machine failed (${status.detail ?? ''}).`);
        assertBudget(`waiting for ${want}`);
        if (Date.now() > until) throw new Error(`The machine was still ${status.state} after ${minutes} minutes.`);
        await pollPause(10_000);
      }
    };
    const waitAnswer = async (minutes: number): Promise<string> => {
      const until = Date.now() + minutes * 60_000;
      let last = '';
      for (;;) {
        try {
          const response = await fetch(`${ref?.url}/`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
          const text = await response.text();
          last = `${response.status} ${text.replace(/\s+/g, ' ').slice(0, 80)}`;
          if (response.status < 500 && response.status !== 404) return last;
        } catch (error) {
          last = error instanceof Error ? error.message : String(error);
        }
        assertBudget('waiting for FLUJO to answer');
        if (Date.now() > until) throw new Error(`FLUJO did not answer at ${ref?.url} within ${minutes} minutes (last: ${last}).`);
        await pollPause(10_000);
      }
    };
    const exec = async (command: string): Promise<{ status: number; stdout?: string; exitCode?: number }> => {
      const answer = await api(`/v2/pods/${ref?.providerMachineId}/exec`, { method: 'POST', body: JSON.stringify({ command: ['sh', '-c', command], timeoutSeconds: 20 }) });
      return { status: answer.status, stdout: answer.json.stdout as string | undefined, exitCode: answer.json.exitCode as number | undefined };
    };

    let failure: unknown;
    try {
      for (const gpu of GPUS) {
        machineKey = randomBytes(5).toString('hex');
        machineKeys.push(machineKey);
        try {
          const made = await runpodAdapter.create(account, {
            machineKey, name: 'fleet-live', size: { cpus: 2, memoryGb: 8, diskGb: 20, gpu }, power: 'sleep-when-idle', idleMinutes: 10,
            image: IMAGE, env: { FLUJO_FLEET_JOIN: randomBytes(16).toString('hex').slice(0, 26) }, secrets: { FLUJO_FLEET_SEAL_SECRET: randomBytes(32).toString('base64url') },
          });
          ref = made.ref;
          billedSince = Date.now();
          note('create on its own disk', made.ref.resources.storage === 'machine-disk' && !made.ref.resources.volume, `${gpu}, pod ${made.ref.providerMachineId} in ${made.ref.region}`);
          break;
        } catch (error) {
          if (isFleetError(error) && error.problem.code === 'PROVIDER_NO_CAPACITY') {
            note(`no ${gpu} free`, true, error.problem.detail);
            await runpodAdapter.cleanup(account, machineKey, {}, {});
            continue;
          }
          throw error;
        }
      }
      if (!ref) throw new Error('RunPod had none of the GPUs tried free.');
      await waitState('online', 10);
      note('running', true, `$${ratePerHour}/hour`);
      note('FLUJO answers at its address', true, `${ref.url}: ${await waitAnswer(10)}`);
      const wrote = await exec(`echo ${machineKey} > ${MARKER} && sync && cat ${MARKER}`);
      const canRun = wrote.status !== 401 && wrote.status !== 403;
      if (canRun) note('a file written to its disk', wrote.status === 200 && wrote.stdout?.trim() === machineKey, `exec ${wrote.status}`);
      else process.stdout.write(`SKIP the disk file check: this key may not run commands in a machine (exec ${wrote.status})\n`);

      await runpodAdapter.sleep(account, ref);
      await waitState('sleeping', 5);
      billedMs += Date.now() - billedSince;
      billedSince = 0;
      note('sleep', true);

      assertBudget('waking');
      await runpodAdapter.wake(account, ref, { image: IMAGE, env: {}, secrets: {} });
      billedSince = Date.now();
      await waitState('online', 10);
      note('wake', true);
      note('FLUJO answers again', true, await waitAnswer(10));
      const read = await exec(`cat ${MARKER}`);
      if (canRun) note('the file is still there after waking', read.status === 200 && read.stdout?.trim() === machineKey, `exec ${read.status}: ${read.stdout?.trim()}`);
    } catch (error) {
      failure = error;
      note('lifecycle', false, error instanceof Error ? error.message : String(error));
    } finally {
      try {
        if (ref) await runpodAdapter.remove(account, ref);
        for (const key of machineKeys) await runpodAdapter.cleanup(account, key, {}, {});
        const left = await api('/v2/pods');
        const pods = ((left.json.pods as Array<{ name?: string }>) ?? []).filter((pod) => machineKeys.some((key) => pod.name?.endsWith(`-${key}`)));
        note('removed, nothing left', pods.length === 0, `${pods.length} pods named for this check`);
      } catch (error) {
        note('removed, nothing left', false, error instanceof Error ? error.message : String(error));
        failure ??= error;
      }
      const after = await balance().catch(() => Number.NaN);
      note('balance after', Number.isFinite(after), `$${after.toFixed(4)} (about $${spent().toFixed(4)} by the pod's rate; RunPod settles usage a little later)`);
      if (process.env.FLUJO_RUNPOD_LIVE_REPORT) {
        await fs.writeFile(process.env.FLUJO_RUNPOD_LIVE_REPORT, JSON.stringify({ image: IMAGE, maxUsd, before, after, estimatedUsd: spent(), steps }, null, 2));
      }
    }
    if (failure) throw failure;
    expect(steps.every((step) => step.ok)).toBe(true);
  });
});
