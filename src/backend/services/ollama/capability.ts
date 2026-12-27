import os from 'os';
import { execFile } from 'child_process';
import { statfs } from 'fs/promises';
import type { LocalAiOffer } from '@/shared/types/model/localAis';
import { createLogger } from '@/utils/logger';
import type { RoomForAis } from './index';
import { loadedBefore } from './loading';

const log = createLogger('backend/services/ollama/capability');

/** Best-effort detected GPU. Only NVIDIA (via nvidia-smi) is probed directly. */
export interface GpuInfo {
  vendor: 'nvidia' | 'apple';
  /** Total VRAM in bytes. For Apple Silicon this is unified memory (≈ system RAM). */
  vramBytes: number;
}

export interface HardwareCapability {
  totalRamBytes: number;
  freeDiskBytes: number | null;
  cpuCores: number;
  platform: NodeJS.Platform;
  arch: string;
  gpu: GpuInfo | null;
  /** The best one that fits this hardware (see {@link suggestModel}), or null when none does. */
  suggestedModel: string | null;
  offers: LocalAiOffer[];
  leastRamBytes: number;
}

/**
 * Official models of ollama.com/library that hold at least 200,000 tokens and can use apps, the best first. Memory is
 * the download plus what 200,000 tokens take: layers with full attention x key/value heads x head size x 4 bytes, from
 * the configuration its maker published.
 */
const LIBRARY = [
  { model: 'qwen4:35b-a3b', name: 'Qwen4 35B', download: 37, memory: 41 },
  { model: 'qwen3.8:27b', name: 'Qwen3.8 27B', download: 18, memory: 31 },
  { model: 'nemotron-3.5-lightning:30b', name: 'Nemotron 3.5 Lightning 30B', download: 19, memory: 21 },
  { model: 'qwen3.5:9b', name: 'Qwen3.5 9B', download: 6.6, memory: 13.2 },
  { model: 'qwen3.5:4b', name: 'Qwen3.5 4B', download: 3.3, memory: 9.9 },
  { model: 'qwen3.5:2b', name: 'Qwen3.5 2B', download: 2.7, memory: 5.2 },
].map(({ model, name, download, memory }) => ({ model, name, downloadBytes: download * 1e9, memoryBytes: memory * 1e9 }));

/** The rest is for the computer itself and what else is open on it. */
const SHARE_OF_RAM = 3 / 4;

export const leastRamBytes = Math.min(...LIBRARY.map(({ memoryBytes }) => memoryBytes)) / SHARE_OF_RAM;

function roomIn({ totalRamBytes, gpu }: { totalRamBytes: number; gpu: GpuInfo | null }): RoomForAis {
  const bytes = totalRamBytes * SHARE_OF_RAM;
  const quickBytes = gpu?.vendor === 'apple' ? bytes : gpu?.vramBytes ?? 0;
  return { bytes: Math.max(bytes, quickBytes), quickBytes };
}

/** The memory of this computer that an AI may take. */
export const roomForAis = async (): Promise<RoomForAis> => roomIn({ totalRamBytes: os.totalmem(), gpu: await detectGpu() });

/**
 * One or two AIs for this much memory: the best that answers quickly, because it fits the graphics card, and the best
 * that fits at all. Where both are the same one, the next smaller one comes second.
 */
export function offersFor({ totalRamBytes, gpu }: { totalRamBytes: number; gpu: GpuInfo | null }): LocalAiOffer[] {
  const { bytes, quickBytes } = roomIn({ totalRamBytes, gpu });
  const fitting = LIBRARY
    .filter(({ memoryBytes }) => memoryBytes <= bytes)
    .map(ai => ({ ...ai, isQuick: ai.memoryBytes <= quickBytes }));
  const best = fitting.find(({ isQuick }) => isQuick) ?? fitting[0];
  if (!best) return [];
  const second = fitting[0] === best ? fitting[1] : fitting[0];
  return second ? [best, second] : [best];
}

/** The name of the best one for this memory, or null when none fits. */
export function suggestModel({ totalRamBytes, vramBytes }: { totalRamBytes: number; vramBytes?: number | null }): string | null {
  const gpu = vramBytes ? { vendor: 'nvidia' as const, vramBytes } : null;
  return offersFor({ totalRamBytes, gpu })[0]?.model ?? null;
}

/** The room where Ollama keeps its models. */
async function freeDiskBytes(): Promise<number | null> {
  const places = [process.env.OLLAMA_MODELS, os.homedir()].filter(place => place !== undefined);
  for (const place of places) {
    const disk = await statfs(place).catch(() => null);
    if (disk) return disk.bavail * disk.bsize;
  }
  return null;
}

/**
 * Best-effort NVIDIA VRAM probe via `nvidia-smi`. Returns total VRAM in bytes, or
 * null when there is no NVIDIA GPU / the tool is absent / it times out. Never
 * throws — GPU detection is optional and must not break the capability check.
 */
function detectNvidiaVramBytes(): Promise<number | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        'nvidia-smi',
        ['--query-gpu=memory.total', '--format=csv,noheader,nounits'],
        { timeout: 2000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          // First GPU's total memory, reported in MiB.
          const firstLine = stdout.split('\n').map((l) => l.trim()).find(Boolean);
          const mib = firstLine ? Number.parseInt(firstLine, 10) : NaN;
          resolve(Number.isFinite(mib) && mib > 0 ? mib * 1024 * 1024 : null);
        }
      );
    } catch (e) {
      log.debug(`nvidia-smi probe threw: ${e instanceof Error ? e.message : String(e)}`);
      resolve(null);
    }
  });
}

let nvidiaVramBytes: number | null = null;

async function detectGpu(): Promise<GpuInfo | null> {
  // Apple Silicon uses unified memory shared with the GPU, so treat system RAM as
  // available VRAM rather than probing (there is no nvidia-smi equivalent).
  if (os.platform() === 'darwin' && os.arch() === 'arm64') {
    return { vendor: 'apple', vramBytes: os.totalmem() };
  }
  nvidiaVramBytes ??= await detectNvidiaVramBytes();
  return nvidiaVramBytes ? { vendor: 'nvidia', vramBytes: nvidiaVramBytes } : null;
}

/** Probe the local hardware and derive what fits it. */
export async function probeCapability(): Promise<HardwareCapability> {
  const totalRamBytes = os.totalmem();
  const [gpu, disk] = await Promise.all([detectGpu(), freeDiskBytes()]);
  const offers = offersFor({ totalRamBytes, gpu });

  return {
    totalRamBytes,
    freeDiskBytes: disk,
    cpuCores: os.cpus().length,
    platform: os.platform(),
    arch: os.arch(),
    gpu,
    suggestedModel: offers[0]?.model ?? null,
    offers: offers.map(offer => ({ ...offer, downloadBytes: Math.max(0, offer.downloadBytes - loadedBefore(offer.model)) })),
    leastRamBytes,
  };
}
