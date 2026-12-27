import type { Locale } from './locale';
const es = {
  browserRequired: 'La voz necesita acceso al micrófono en una conexión segura. Puedes escribir.',
  playbackBlocked: 'Activa el sonido para escuchar la voz.', microphoneDenied: 'Habilita el micrófono o usa el teclado.',
  streamFailed: 'La voz se interrumpió. Puedes volver a conectarte o escribir.', unsupportedAudio: 'El audio no es compatible.',
  speechUnrecognized: 'No pude reconocer lo que dijiste. Intenta de nuevo.',
  providerUnavailable: 'La voz no está disponible. Puedes escribir.',
  localSpeechUnavailable: 'La voz local no está disponible. Tu respuesta sigue guardada.',
};
const pt: typeof es = {
  browserRequired: 'A voz precisa de acesso ao microfone em uma conexão segura. Você pode escrever.',
  playbackBlocked: 'Ative o som para ouvir a voz.', microphoneDenied: 'Ative o microfone ou use o teclado.',
  streamFailed: 'A voz foi interrompida. Você pode conectar novamente ou escrever.', unsupportedAudio: 'O áudio não é compatível.',
  speechUnrecognized: 'Não reconheci o que você disse. Tente novamente.',
  providerUnavailable: 'A voz está indisponível. Você pode escrever.',
  localSpeechUnavailable: 'A voz local não está disponível. Sua resposta continua salva.',
};
const en: typeof es = {
  browserRequired: 'Voice needs microphone access on a secure connection. You can type.',
  playbackBlocked: 'Enable sound to hear the voice.', microphoneDenied: 'Enable the microphone or use text.',
  streamFailed: 'Voice was interrupted. Reconnect or use text.', unsupportedAudio: 'The audio format is incompatible.',
  speechUnrecognized: 'I couldn’t recognize that. Try again.',
  providerUnavailable: 'Voice is unavailable. You can type.',
  localSpeechUnavailable: 'Local speech is unavailable. Your reply remains saved.',
};
const de: typeof es = {
  browserRequired: 'Zum Sprechen braucht es das Mikrofon und eine sichere Verbindung. Du kannst schreiben.',
  playbackBlocked: 'Schalte den Ton ein, um die Stimme zu hören.', microphoneDenied: 'Erlaube das Mikrofon oder schreibe.',
  streamFailed: 'Die Stimme wurde unterbrochen. Verbinde dich neu oder schreibe.', unsupportedAudio: 'Dieses Audioformat passt nicht.',
  speechUnrecognized: 'Das habe ich nicht verstanden. Versuche es noch einmal.',
  providerUnavailable: 'Die Stimme ist gerade nicht verfügbar. Du kannst schreiben.',
  localSpeechUnavailable: 'Die lokale Stimme ist nicht verfügbar. Deine Antwort bleibt gespeichert.',
};
const fr: typeof es = {
  browserRequired: 'Pour parler, il faut le micro et une connexion sécurisée. Tu peux écrire.',
  playbackBlocked: 'Active le son pour entendre la voix.', microphoneDenied: 'Autorise le micro ou écris.',
  streamFailed: 'La voix a été interrompue. Reconnecte-toi ou écris.', unsupportedAudio: 'Ce format audio n’est pas compatible.',
  speechUnrecognized: 'Je n’ai pas compris. Réessaie.',
  providerUnavailable: 'La voix est indisponible. Tu peux écrire.',
  localSpeechUnavailable: 'La voix locale est indisponible. Ta réponse reste enregistrée.',
};
const it: typeof es = {
  browserRequired: 'Per parlare servono il microfono e una connessione sicura. Puoi scrivere.',
  playbackBlocked: 'Attiva l’audio per sentire la voce.', microphoneDenied: 'Consenti il microfono o scrivi.',
  streamFailed: 'La voce si è interrotta. Ricollegati o scrivi.', unsupportedAudio: 'Questo formato audio non è compatibile.',
  speechUnrecognized: 'Non ho capito. Riprova.',
  providerUnavailable: 'La voce non è disponibile. Puoi scrivere.',
  localSpeechUnavailable: 'La voce locale non è disponibile. La tua risposta resta salvata.',
};
const zh: typeof es = {
  browserRequired: '语音需要麦克风权限和安全连接。你可以打字。',
  playbackBlocked: '请打开声音以收听语音。', microphoneDenied: '请允许使用麦克风，或者打字。',
  streamFailed: '语音中断了。请重新连接，或者打字。', unsupportedAudio: '不支持这种音频格式。',
  speechUnrecognized: '我没有听清，请再说一遍。',
  providerUnavailable: '语音暂不可用。你可以打字。',
  localSpeechUnavailable: '本地语音不可用。你的回答仍已保存。',
};
export function voiceCopy(locale: Locale) { return ({ en, es, de, fr, it, pt, zh })[locale]; }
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
