import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeLocale } from './locale';
import { voiceCopy } from './voiceLocale';

export interface PocketResult { conversationId: string; messageId: string; locale: string; piece?: number }
/** A host that speaks a long reply piece by piece says here how many pieces there are. */
export const POCKET_PIECES_HEADER = 'x-speech-pieces';
const STANDSTILL_MS = 60_000, RUNAWAY_AUDIO_BYTES = 44 + 24_000 * 2 * 120;

async function readAudio(response: Response): Promise<Blob> {
  const reader = response.ok && response.headers.get('content-type')?.split(';')[0] === 'audio/wav' ? response.body?.getReader() : undefined;
  if (!reader) { await response.body?.cancel(); throw new Error('Local speech unavailable.'); }
  let bytes = 0; const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    while (true) {
      const item = await reader.read(); if (item.done) break;
      bytes += item.value.length; if (bytes > RUNAWAY_AUDIO_BYTES) throw new Error('Invalid local audio.');
      chunks.push(new Uint8Array(item.value));
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (bytes < 46) throw new Error('Invalid local audio.');
  return new Blob(chunks, { type: 'audio/wav' });
}
function play(audio: HTMLAudioElement, signal: AbortSignal, onStart: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { audio.pause(); reject(signal.reason); }, { once: true });
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error('Local speech could not play.'));
    audio.play().then(onStart, reject);
  });
}

/** Output only. The host supplies authenticated canonical-result transport. Each piece is fetched while the one before it plays. */
export function usePocketSpeech(request: (result: PocketResult, signal: AbortSignal) => Promise<Response>) {
  const currentRequest = useRef(request); currentRequest.current = request;
  const [enabled, setEnabled] = useState(false), [speaking, setSpeaking] = useState(false), [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const stop = useCallback(() => { active.current?.abort(); active.current = null; setSpeaking(false); }, []);
  const disable = useCallback(() => { stop(); setEnabled(false); }, [stop]);
  const enable = useCallback(() => { stop(); setError(''); setEnabled(true); }, [stop]);
  const speak = useCallback((result: PocketResult) => {
    stop(); setError('');
    const owned = new AbortController(), urls = new Set<string>(); active.current = owned;
    const release = (url: string) => { if (urls.delete(url)) URL.revokeObjectURL(url); };
    const ask = async (piece: number): Promise<{ url: string; last: boolean }> => {
      const response = await currentRequest.current(piece ? { ...result, piece } : result, AbortSignal.any([owned.signal, AbortSignal.timeout(STANDSTILL_MS)]));
      const audio = await readAudio(response); owned.signal.throwIfAborted();
      const url = URL.createObjectURL(audio); urls.add(url);
      return { url, last: !(piece + 1 < Number(response.headers.get(POCKET_PIECES_HEADER))) };
    };
    const load = (piece: number) => ask(piece).catch(() => { owned.signal.throwIfAborted(); return ask(piece); });
    const speakAll = async () => {
      let next: ReturnType<typeof load> | undefined = load(0);
      for (let piece = 1; next; piece++) {
        const { url, last }: { url: string; last: boolean } = await next;
        next = last ? undefined : load(piece);
        next?.catch(() => {});
        await play(new Audio(url), owned.signal, () => { if (!owned.signal.aborted) setSpeaking(true); });
        release(url);
      }
    };
    owned.signal.addEventListener('abort', () => urls.forEach(release), { once: true });
    void speakAll().catch(() => { if (active.current === owned) setError(voiceCopy(normalizeLocale(result.locale)).localSpeechUnavailable); })
      .finally(() => { if (active.current === owned) stop(); });
  }, [stop]);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  return { enabled, speaking, error, enable, disable, stop, speak };
}
