import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SourceScannerState } from '@/shared/mcpSecurityReview';
import { getAppDir } from '@/utils/paths';
import { settleChildProcess, type ChildExit } from '@/utils/process/settleChildProcess';
import { createProgressSignal } from '@/utils/progressWait';
import { docker, dockerEnvironment, DockerMissingError, OUTPUT_LIMIT, PREPARED_IMAGE, scannerImageId } from './runner';

interface Preparation { running: boolean; done: Set<string>; steps: Set<string>; failure?: string }
const host = globalThis as typeof globalThis & { __flujoSourceScannerPreparation?: Preparation };

/** Whether sources can be checked on this machine, and what is missing when they cannot. */
export async function sourceScannerState(): Promise<SourceScannerState> {
  const preparation = host.__flujoSourceScannerPreparation;
  if (preparation?.running) {
    return { state: 'preparing', done: preparation.done.size, steps: preparation.steps.size };
  }
  try {
    const server = await docker(['version', '--format', '{{.Server.Os}}']);
    if (server.exitCode !== 0 || server.stdout.trim() !== 'linux') return { state: 'docker-stopped' };
  } catch (error) {
    return { state: error instanceof DockerMissingError ? 'no-docker' : 'docker-stopped' };
  }
  try {
    await scannerImageId();
    return { state: 'ready' };
  } catch {
    if (process.env.FLUJO_SKILLSPECTOR_IMAGE?.trim()) return { state: 'administrator-image-missing' };
    const buildx = await docker(['buildx', 'version']).catch(() => undefined);
    if (buildx && buildx.exitCode !== 0) return { state: 'no-buildx' };
    return { state: 'not-prepared', ...(preparation?.failure ? { failure: preparation.failure } : {}) };
  }
}

/** Builds the pinned engine once in the background; asking again while it runs changes nothing. */
export async function prepareSourceScanner(): Promise<SourceScannerState> {
  const state = await sourceScannerState();
  if (state.state !== 'not-prepared' || host.__flujoSourceScannerPreparation?.running) return sourceScannerState();
  const preparation: Preparation = { running: true, done: new Set(), steps: new Set() };
  host.__flujoSourceScannerPreparation = preparation;
  void build(preparation).catch((error: unknown) => {
    preparation.failure = error instanceof Error ? error.message : String(error);
  }).finally(() => { preparation.running = false; });
  return sourceScannerState();
}

async function build(preparation: Preparation): Promise<void> {
  // Read from standard input, so Docker gets this one file and nothing else of the installation.
  const dockerfile = await fs.readFile(path.join(getAppDir(), 'docker', 'skillspector.Dockerfile'));
  const child = spawn('docker', ['build', '--progress=plain', '--tag', PREPARED_IMAGE, '-'], {
    shell: false, windowsHide: true, env: { ...dockerEnvironment(), DOCKER_BUILDKIT: '1' }, stdio: ['pipe', 'ignore', 'pipe'],
  });
  const progress = createProgressSignal();
  let rest = '';
  let last = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    progress.advance();
    const lines = (rest + text).split(/\r?\n/);
    rest = (lines.pop() ?? '').slice(-OUTPUT_LIMIT);
    for (const line of lines) {
      if (line.trim()) last = line.trim().slice(0, 300);
      const step = /^#(\d+) /.exec(line)?.[1];
      if (!step) continue;
      preparation.steps.add(step);
      if (/^#\d+ (DONE|CACHED)/.test(line)) preparation.done.add(step);
    }
  });
  child.stdin.on('error', () => undefined);
  const close = new Promise<void>(done => { child.once('close', () => done()); });
  const exit = new Promise<ChildExit>((done, failed) => {
    child.once('error', () => failed(new DockerMissingError()));
    child.once('exit', (code, signal) => done({ code, signal }));
  });
  child.stdin.end(dockerfile);
  const { code } = await exit;
  await settleChildProcess(child, { what: 'Preparing the source check', exit, close, startupMs: 0, progress }).catch(() => undefined);
  if (code !== 0) throw new Error(last || `docker build ended with code ${code}`);
}
