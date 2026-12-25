import type { Locale } from './locale';
const es = {
  browserRequired: 'La voz necesita acceso al micrófono en una conexión segura. Puedes escribir.',
  playbackBlocked: 'Activa el sonido para escuchar la voz.', microphoneDenied: 'Habilita el micrófono o usa el teclado.',
  streamFailed: 'La voz se interrumpió. Puedes volver a conectarte o escribir.', unsupportedAudio: 'El audio no es compatible.',
  speechUnrecognized: 'No pude reconocer lo que dijiste. Intenta de nuevo.',
  providerUnavailable: 'La voz no está disponible. Puedes escribir.',
};
const pt: typeof es = {
  browserRequired: 'A voz precisa de acesso ao microfone em uma conexão segura. Você pode escrever.',
  playbackBlocked: 'Ative o som para ouvir a voz.', microphoneDenied: 'Ative o microfone ou use o teclado.',
  streamFailed: 'A voz foi interrompida. Você pode conectar novamente ou escrever.', unsupportedAudio: 'O áudio não é compatível.',
  speechUnrecognized: 'Não reconheci o que você disse. Tente novamente.',
  providerUnavailable: 'A voz está indisponível. Você pode escrever.',
};
const en: typeof es = {
  browserRequired: 'Voice needs microphone access on a secure connection. You can type.',
  playbackBlocked: 'Enable sound to hear the voice.', microphoneDenied: 'Enable the microphone or use text.',
  streamFailed: 'Voice was interrupted. Reconnect or use text.', unsupportedAudio: 'The audio format is incompatible.',
  speechUnrecognized: 'I couldn’t recognize that. Try again.',
  providerUnavailable: 'Voice is unavailable. You can type.',
};
export function voiceCopy(locale: Locale) { return ({ es, pt, en })[locale]; }
export class VoiceLocaleError extends Error {
  /** Asking again in a moment may help. */
  constructor(readonly key: keyof typeof es, readonly temporary = false) { super(key); }
}
export function voiceError(locale: Locale, error: unknown, fallback: keyof typeof es = 'providerUnavailable') {
  return voiceCopy(locale)[error instanceof VoiceLocaleError ? error.key : fallback];
}
export function voiceRequestError(_status: number, _code: unknown) { return new VoiceLocaleError('providerUnavailable'); }
/** A missing key, a refused key, an empty balance and an answer of the wrong kind are the same when asked again. */
const LASTING = ['voice_unconfigured', 'voice_configuration_error', 'voice_quota_exhausted', 'invalid_native_audio_stream', 'native_audio_incomplete'];
export async function voiceResponseError(response: Response) {
  const code: unknown = await response.json().then((body: { code?: unknown } | null) => body?.code, () => undefined);
  if (code === 'speech_refused') return new VoiceLocaleError('speechUnrecognized');
  return new VoiceLocaleError('providerUnavailable', (response.status >= 500 || [408, 429].includes(response.status)) && !LASTING.includes(String(code)));
}
