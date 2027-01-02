import { webcrypto } from 'node:crypto';
import {
  AudioTranscriptionError,
  speechModelId,
  transcribeAudioFile,
} from '@/backend/services/transcription/audioTranscription';
import {
  MAX_TRANSCRIPTION_AUDIO_BYTES,
  getTranscriptionAudioExtension,
} from '@/shared/transcription/audio';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/chatAttachments/audioTranscript');

/**
 * Transcripts of sound files added to a chat, for models that cannot listen
 * (#1224). They use the same model as the microphone (`speechModelId`).
 * A conversation re-sends its sound file on every turn, so transcripts are
 * kept for the most recent files; a failure is not kept, so the next message
 * tries again.
 */
export type AudioTranscript =
  | { kind: 'text'; text: string }
  /** No transcription model is set up. */
  | { kind: 'no-model' }
  /** The transcription service does not take this sound format. */
  | { kind: 'unsupported-format' }
  | { kind: 'failed'; reason: string };

export type Transcriber = (audio: { bytes: Uint8Array; mimeType: string; name: string }) => Promise<AudioTranscript>;

const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const MAX_ENTRIES = 64;
const cache = new Map<string, Promise<AudioTranscript>>();

/** `.opus` files are Ogg files, which transcription services take under that name. */
function transcriptionMime(mimeType: string): string {
  const base = mimeType.split(';', 1)[0].trim().toLowerCase();
  return base === 'audio/opus' ? 'audio/ogg' : base;
}

async function transcribe(audio: { bytes: Uint8Array; mimeType: string; name: string }, modelId: string): Promise<AudioTranscript> {
  const mimeType = transcriptionMime(audio.mimeType);
  const extension = getTranscriptionAudioExtension(mimeType) ?? 'bin';
  const base = audio.name.replace(/\.[^.]*$/, '') || 'audio';
  const file = new File([Buffer.from(audio.bytes)], `${base}.${extension}`, { type: mimeType });
  try {
    return { kind: 'text', text: await transcribeAudioFile(file, modelId, { signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS) }) };
  } catch (error) {
    log.warn('Could not transcribe a chat sound file', error);
    const reason = error instanceof AudioTranscriptionError
      ? error.message
      : (error as { name?: string })?.name === 'TimeoutError' ? 'it took too long' : 'the transcription service did not answer';
    return { kind: 'failed', reason };
  }
}

export const transcribeChatAudio: Transcriber = async (audio) => {
  if (!getTranscriptionAudioExtension(transcriptionMime(audio.mimeType))) return { kind: 'unsupported-format' };
  if (audio.bytes.byteLength > MAX_TRANSCRIPTION_AUDIO_BYTES) return { kind: 'failed', reason: 'the file is larger than 25 MB' };
  const modelId = await speechModelId().catch((error: unknown) => {
    log.warn('Could not look up a transcription model', error);
    return undefined;
  });
  if (!modelId) return { kind: 'no-model' };
  const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', audio.bytes)).toString('hex');
  const key = `${modelId}:${digest}`;
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const pending = transcribe(audio, modelId);
  cache.set(key, pending);
  pending.then(result => { if (result.kind !== 'text') cache.delete(key); }, () => cache.delete(key));
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  return pending;
};
