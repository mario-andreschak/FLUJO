import { ollamaAddresses } from '@/utils/paths';
import { createLogger } from '@/utils/logger';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import { passedOnTo } from '@/shared/types/model/passedOn';
import { createNdjsonParser } from '@/shared/utils/ndjson';

const log = createLogger('backend/services/ollama');

/**
 * Thin HTTP client for a local Ollama server.
 *
 * FLUJO always talks to Ollama over HTTP (never by shelling out to the `ollama`
 * CLI), so this works identically whether Ollama runs in the same container, a
 * compose sidecar, or on the host. The base URL comes from {@link findOllama}.
 */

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
    const res = await fetch(`${url}/api/tags`);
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

/** List the models already pulled on the Ollama server. Empty array on any error. */
export async function listTags(url: string): Promise<OllamaTag[]> {
  try {
    const res = await fetch(`${url}/api/tags`);
    if (!res.ok) return [];
    const body = (await res.json()) as { models?: OllamaTag[] };
    return Array.isArray(body.models) ? body.models : [];
  } catch (err) {
    log.debug(`listTags failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** What FLUJO needs at least, so that an agent keeps its instructions, its apps and the chat in mind. */
export const WHOLE_CONTEXT = 200_000;

/** Where Ollama passes the questions to this model on to. Nothing for one that runs where that Ollama runs. */
export const hostBehind = ({ name, remote_host: address }: OllamaTag): string | undefined =>
  passedOnTo({ name, passedOnTo: address && (URL.canParse(address) ? new URL(address).hostname : address) });

/** What Ollama says about one of its models, and how many tokens it can hold at most. */
async function describe(url: string, model: string): Promise<{ longest: number; passedOnTo?: string }> {
  const res = await fetch(`${url}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  if (!res.ok) throw new Error(`Ollama could not describe "${model}" (HTTP ${res.status})`);
  const { model_info, remote_host } = (await res.json()) as { model_info?: Record<string, unknown>; remote_host?: string };
  const length = Object.entries(model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1];
  return { longest: typeof length === 'number' ? length : 0, passedOnTo: hostBehind({ name: model, remote_host }) };
}

const WHOLE_CONTEXT_COPY = '-flujo';

/** What this Ollama has: the models that run there, those of them that can hold the whole context, and what it only passes questions on to. */
export async function listAis(url: string): Promise<Pick<LocalAiCapability, 'installedModels' | 'wholeContext' | 'passedOn'>> {
  const tags = (await listTags(url)).map(tag => ({ name: tag.name, host: hostBehind(tag) }));
  const originals = tags.filter(({ name }) => !name.endsWith(WHOLE_CONTEXT_COPY));
  const lengths = await Promise.all(originals.map(({ name }) => describe(url, name).then(({ longest }) => longest, () => 0)));
  const able = originals.filter((_, index) => lengths[index] >= WHOLE_CONTEXT);
  return {
    installedModels: tags.flatMap(({ name, host }) => host ? [] : [name]),
    wholeContext: able.flatMap(({ name, host }) => host ? [] : [name]),
    passedOn: able.flatMap(({ name, host }) => host ? [{ name, host }] : []),
  };
}

/**
 * Ollama starts a model with a few thousand tokens whatever it can hold, and a chat request cannot change that. So the
 * model gets a second name with the whole context as its setting. It shares its files with the first one. A model that
 * answers somewhere else has its whole context there.
 */
export async function withWholeContext(url: string, model: string): Promise<{ model: string; contextWindow: number; passedOnTo?: string }> {
  const { longest, passedOnTo: host } = await describe(url, model);
  if (longest < WHOLE_CONTEXT) throw new Error(`"${model}" cannot hold ${WHOLE_CONTEXT} tokens`);
  if (host) return { model, contextWindow: longest, passedOnTo: host };
  const name = `${model}${model.includes(':') ? '' : ':latest'}${WHOLE_CONTEXT_COPY}`;
  const res = await fetch(`${url}/api/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: name, from: model, parameters: { num_ctx: WHOLE_CONTEXT }, stream: false }),
  });
  if (!res.ok) throw new Error(`Ollama could not prepare "${model}" (HTTP ${res.status})`);
  await res.text();
  return { model: name, contextWindow: WHOLE_CONTEXT };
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
