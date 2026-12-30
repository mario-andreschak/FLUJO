import { ollamaAddresses } from '@/utils/paths';
import { createLogger } from '@/utils/logger';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import { createNdjsonParser } from '@/shared/utils/ndjson';

const log = createLogger('backend/services/ollama');

/**
 * Thin HTTP client for a local Ollama server.
 *
 * FLUJO always talks to Ollama over HTTP (never by shelling out to the `ollama`
 * CLI), so this works identically whether Ollama runs in the same container, a
 * compose sidecar, or on the host. The base URL comes from {@link findOllama}.
 */

/** An Ollama that is there says at once what it has. One that takes the question and says nothing counts as not there. */
const LISTS_WITHIN_MS = 10_000;
/** What it says about one model, and the second name it gives one, go through the disk, which may have to wake up first. */
const DESCRIBES_WITHIN_MS = 60_000;

/** A model already present on the Ollama server (subset of the /api/tags shape). */
export interface OllamaTag {
  name: string;
  /** Set on a model this Ollama does not run itself: the address that answers instead. */
  remote_host?: string;
  size?: number;
}

/** One progress line from Ollama's streaming /api/pull response. */
export interface OllamaPullProgress {
  status?: string;
  digest?: string;
  total?: number;
  completed?: number;
  error?: string;
}

/**
 * Is an Ollama server reachable? Returns false for any error (connection
 * refused, timeout, non-2xx) so callers can branch without try/catch.
 */
export async function isReachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(LISTS_WITHIN_MS) });
    return res.ok;
  } catch (err) {
    log.debug(`Ollama not reachable: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** The first address where Ollama answers. While it answers nowhere, the last one: a container has nothing of its own. */
export async function findOllama(): Promise<string> {
  const addresses = ollamaAddresses();
  const last = addresses.pop()!;
  for (const address of addresses) if (await isReachable(address)) return address;
  return last;
}

async function readTags(url: string): Promise<OllamaTag[] | null> {
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(LISTS_WITHIN_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: OllamaTag[] };
    return Array.isArray(body.models) ? body.models : [];
  } catch (err) {
    log.debug(`listTags failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** List the models already pulled on the Ollama server. Empty array on any error. */
export async function listTags(url: string): Promise<OllamaTag[]> {
  return (await readTags(url)) ?? [];
}

/** What FLUJO needs at least, so that an agent keeps its instructions, its apps and the chat in mind. */
export const WHOLE_CONTEXT = 200_000;

/** Where Ollama passes the questions to this model on to. Nothing for one that runs where that Ollama runs. */
export const hostBehind = ({ remote_host: address }: Pick<OllamaTag, 'remote_host'>): string | undefined =>
  (address && (URL.canParse(address) ? new URL(address).hostname : address.trim())) || undefined;

/** The memory an AI may take, and the part of it that makes it answer quickly. */
export interface RoomForAis { bytes: number; quickBytes: number }

interface ModelInfo {
  /** The tokens it can hold at most. */
  longest: number;
  /** What a model keeps in memory for each token. Nothing when Ollama does not say how it is built. */
  bytesPerToken?: number;
  passedOnTo?: string;
}

/** Layers x key/value heads x head size x 4 bytes. A layer that looks back only a little counts as a whole one, so this is never too low. */
function bytesPerToken(info: (name: string) => unknown): number | undefined {
  const layers = info('block_count');
  const heads = info('attention.head_count');
  const kvHeads = info('attention.head_count_kv') ?? heads;
  const headSize = info('attention.key_length') ?? Number(info('embedding_length')) / Number(heads);
  const bytes = 4 * Number(layers) * Number(kvHeads) * Number(headSize);
  return bytes > 0 && Number.isFinite(bytes) ? bytes : undefined;
}

/** What Ollama says about one of its models. */
async function describe(url: string, model: string): Promise<ModelInfo> {
  const res = await fetch(`${url}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(DESCRIBES_WITHIN_MS),
  });
  if (!res.ok) throw new Error(`Ollama could not describe "${model}" (HTTP ${res.status})`);
  const { model_info, remote_host } = (await res.json()) as { model_info?: Record<string, unknown>; remote_host?: string };
  const info = (name: string) => Object.entries(model_info ?? {}).find(([key]) => key.endsWith(`.${name}`))?.[1];
  const length = info('context_length');
  return { longest: typeof length === 'number' ? length : 0, bytesPerToken: bytesPerToken(info), passedOnTo: hostBehind({ remote_host }) };
}

/** As many tokens as fit into the memory, but not so many that a quick AI becomes a slow one. Never fewer than FLUJO needs. */
function tokensThatFit({ longest, bytesPerToken: each }: ModelInfo, modelBytes: number | undefined, room: RoomForAis | undefined): number {
  if (!room || !each || !modelBytes) return WHOLE_CONTEXT;
  const isQuick = modelBytes + WHOLE_CONTEXT * each <= room.quickBytes;
  const fitting = Math.floor(((isQuick ? room.quickBytes : room.bytes) - modelBytes) / each);
  return Math.min(longest, Math.max(WHOLE_CONTEXT, fitting));
}

const WHOLE_CONTEXT_COPY = '-flujo';

export async function hostsBehindModels(url: string, names: readonly string[]): Promise<Map<string, string | undefined> | null> {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const tags = await readTags(url);
  if (!tags) return null;
  const byTag = new Map<string, string | undefined>();
  for (const tag of tags) {
    const host = hostBehind(tag);
    byTag.set(tag.name, host);
    if (tag.name.endsWith(':latest')) {
      const short = tag.name.slice(0, -':latest'.length);
      if (!byTag.has(short)) byTag.set(short, host);
    }
  }
  const entries = await Promise.all(unique.map(async (name): Promise<[string, string | undefined] | null> => {
    const base = name.endsWith(WHOLE_CONTEXT_COPY) ? name.slice(0, -WHOLE_CONTEXT_COPY.length) : name;
    const withLatest = base.includes(':') ? base : `${base}:latest`;
    const fromTag = byTag.get(name) ?? byTag.get(base) ?? byTag.get(withLatest);
    if (fromTag) return [name, fromTag];
    let confirmed = false;
    for (const candidate of [...new Set([name, base, withLatest])]) {
      const shown = await describe(url, candidate).then(
        ({ passedOnTo: host }) => ({ ok: true as const, host }),
        () => ({ ok: false as const, host: undefined }),
      );
      if (shown.host) return [name, shown.host];
      if (shown.ok) {
        confirmed = true;
        if (candidate !== name || base === name) break;
      }
    }
    return confirmed ? [name, undefined] : null;
  }));
  return new Map(entries.filter((entry): entry is [string, string | undefined] => entry !== null));
}

/** What this Ollama has: the models that run there, those of them that can hold the whole context, and what it only passes questions on to. */
export async function listAis(url: string): Promise<Pick<LocalAiCapability, 'installedModels' | 'wholeContext' | 'passedOn'>> {
  const rawTags = (await listTags(url)).map(tag => ({ name: tag.name, host: hostBehind(tag) }));
  const rawOriginals = rawTags.filter(({ name }) => !name.endsWith(WHOLE_CONTEXT_COPY));
  const described = await Promise.all(rawOriginals.map(({ name }) => describe(url, name).then(
    ({ longest, passedOnTo }) => ({ longest, passedOnTo }),
    () => ({ longest: 0, passedOnTo: undefined }),
  )));
  const originalHosts = new Map(rawOriginals.map(({ name, host }, index) => [name, host ?? described[index].passedOnTo]));
  const tags = rawTags.map(({ name, host }) => ({
    name,
    host: host ?? (name.endsWith(WHOLE_CONTEXT_COPY) ? originalHosts.get(name.slice(0, -WHOLE_CONTEXT_COPY.length)) : originalHosts.get(name)),
  }));
  const originals = rawOriginals.map(({ name }, index) => ({ name, host: originalHosts.get(name), longest: described[index].longest }));
  const able = originals.filter(({ longest }) => longest >= WHOLE_CONTEXT);
  return {
    installedModels: tags.flatMap(({ name, host }) => host ? [] : [name]),
    wholeContext: able.flatMap(({ name, host }) => host ? [] : [name]),
    passedOn: able.flatMap(({ name, host }) => host ? [{ name, host }] : []),
  };
}

/**
 * Ollama starts a model with a few thousand tokens whatever it can hold, and a chat request cannot change that. So the
 * model gets a second name with its context as its setting: what it can hold and the memory has room for. It shares its
 * files with the first one. A model that answers somewhere else has its whole context there.
 */
export async function withWholeContext(url: string, model: string, room?: RoomForAis): Promise<{ model: string; contextWindow: number; passedOnTo?: string }> {
  const info = await describe(url, model);
  const { longest, passedOnTo: host } = info;
  if (longest < WHOLE_CONTEXT) throw new Error(`"${model}" cannot hold ${WHOLE_CONTEXT} tokens`);
  if (host) return { model, contextWindow: longest, passedOnTo: host };
  const tag = `${model}${model.includes(':') ? '' : ':latest'}`;
  const name = `${tag}${WHOLE_CONTEXT_COPY}`;
  const contextWindow = tokensThatFit(info, (await listTags(url)).find(known => known.name === tag)?.size, room);
  const res = await fetch(`${url}/api/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: name, from: model, parameters: { num_ctx: contextWindow }, stream: false }),
    signal: AbortSignal.timeout(DESCRIBES_WITHIN_MS),
  });
  if (!res.ok) throw new Error(`Ollama could not prepare "${model}" (HTTP ${res.status})`);
  await res.text();
  return { model: name, contextWindow };
}

/**
 * Pull a model, invoking `onProgress` for every progress line Ollama streams.
 *
 * Ollama's /api/pull returns NDJSON, so we reuse the same line parser as FLUJO's
 * own command streams. Resolves after a terminal success status. Rejects when
 * the stream ends without success or on a transport /
 * non-2xx error; an error reported *inside* the stream is surfaced via a progress
 * line with an `error` field (the caller decides how to treat it) and the stream
 * simply ends.
 */
export async function pull(
  model: string,
  onProgress: (progress: OllamaPullProgress) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${await findOllama()}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama pull failed (HTTP ${res.status})${text ? `: ${text}` : ''}`);
  }
  if (!res.body) {
    throw new Error('Ollama pull returned no response body');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createNdjsonParser<OllamaPullProgress>();
  let succeeded = false;
  let streamErrored = false;
  const report = (progress: OllamaPullProgress) => {
    if (progress.error) streamErrored = true;
    if (progress.status === 'success') succeeded = true;
    onProgress(progress);
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const line of parser.push(decoder.decode(value, { stream: true }))) {
        report(line);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      for (const line of parser.push(tail)) report(line);
    }
    for (const line of parser.flush()) report(line);
    if (!succeeded && !streamErrored) {
      throw new Error('Ollama pull ended without a success status');
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

/**
 * Unload a model from Ollama VRAM by sending `keep_alive: 0` to the native
 * `/api/generate` endpoint. Non-fatal: if the server is unreachable or returns
 * a non-2xx the error is logged but NOT re-thrown, so the caller's completion
 * attempt can still proceed.
 *
 * @param ollamaRoot  Normalised Ollama server root URL (no /v1 suffix).
 * @param modelName   Technical model name (e.g. "llama3.2:3b").
 */
export async function unloadModel(ollamaRoot: string, modelName: string): Promise<void> {
  const url = `${ollamaRoot}/api/generate`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelName, keep_alive: 0 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      log.info(`[ollama] Unloaded model "${modelName}" from VRAM on ${ollamaRoot}`);
    } else {
      log.warn(`[ollama] Failed to unload model "${modelName}" from ${ollamaRoot}: HTTP ${res.status}`);
    }
    // Drain the body to avoid keep-alive socket leaks
    await res.text().catch(() => {});
  } catch (err) {
    log.warn(`[ollama] unloadModel fetch error for "${modelName}" on ${ollamaRoot}`, { err });
  }
}

/**
 * Render one Ollama pull-progress line as a human-readable console line, matching
 * the stdout the streaming console already knows how to display. Pure + exported
 * so it can be unit-tested.
 */
export function formatPullProgress(p: OllamaPullProgress): string {
  const status = p.status || 'pulling';
  if (typeof p.total === 'number' && p.total > 0 && typeof p.completed === 'number') {
    const pct = Math.min(100, Math.round((p.completed / p.total) * 100));
    const doneMb = (p.completed / (1024 * 1024)).toFixed(0);
    const totalMb = (p.total / (1024 * 1024)).toFixed(0);
    return `${status} — ${pct}% (${doneMb}/${totalMb} MB)`;
  }
  return status;
}
