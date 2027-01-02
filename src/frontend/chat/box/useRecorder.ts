import { useEffect, useRef, useState } from 'react';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n';
import { createTranscriptionFile, transcribe } from '@/frontend/services/transcription';

/** The ones speech services take, the smallest first. */
const formats = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

interface Recording {
  end: AbortController;
  recorder?: MediaRecorder;
}

interface Options {
  onText: (text: string) => void;
  /** The recording itself, when it did not become text. */
  onSound: (file: File) => void;
  /** Another try made text of this recording, which had stayed as a file. */
  onSoundWritten: (file: File) => void;
  onRemark: (key: TranslationKey) => void;
}

/**
 * Speaking instead of typing. What was said is never lost: without a text the recording stays as a file, and it goes to
 * the box that is on the screen when it is ready.
 */
export function useRecorder(options: Options) {
  const latest = useLatest(options);
  const { settings } = useStorage();
  const { t } = useI18n();
  const recording = useRef<Recording>(undefined);
  /** The last one that did not become text at once. */
  const unwritten = useRef<{ sound: Blob; file: File }>(undefined);
  const [state, setState] = useState<'idle' | 'asking' | 'recording' | 'writing'>('idle');
  const [startedAt, setStartedAt] = useState(0);

  const letGo = () => {
    const { recorder, end } = recording.current ?? {};
    recording.current = undefined;
    end?.abort();
    if (recorder?.state === 'recording') recorder.stop();
    recorder?.stream.getTracks().forEach(track => track.stop());
  };
  useEffect(() => letGo, []);

  const write = async (sound: Blob, signal: AbortSignal, kept?: File) => {
    const { success, text, code } = await transcribe(sound, { language: settings.speech?.language || navigator.language, signal });
    if (signal.aborted) return;
    if (success && text.trim()) {
      latest.current.onText(text.trim());
      if (kept) latest.current.onSoundWritten(kept);
      return;
    }
    if (!kept) {
      const file = createTranscriptionFile(sound, t('chat.box.recording')) ?? new File([sound], t('chat.box.recording'));
      unwritten.current = { sound, file };
      latest.current.onSound(file);
    }
    latest.current.onRemark(code === 'missing-model' ? 'chat.box.noSpeechAi' : 'chat.box.notWritten');
  };
  const writeUntilDone = async (end: AbortController, sound: Blob, kept?: File) => {
    setState('writing');
    await write(sound, end.signal, kept).finally(() => {
      if (end.signal.aborted) return;
      recording.current = undefined;
      setState('idle');
    });
  };

  return {
    state,
    startedAt,
    async start() {
      if (recording.current) return;
      if (window.isSecureContext === false) {
        latest.current.onRemark('chat.box.microphoneNeedsSecure');
        return;
      }
      const end = new AbortController();
      recording.current = { end };
      setState('asking');
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (end.signal.aborted) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const mimeType = formats.find(format => MediaRecorder.isTypeSupported(format));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const heard: Blob[] = [];
        recorder.ondataavailable = ({ data }) => { if (data.size) heard.push(data); };
        recorder.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
          if (end.signal.aborted) return;
          void writeUntilDone(end, new Blob(heard, { type: recorder.mimeType }));
        };
        recording.current = { recorder, end };
        recorder.start(1_000);
        setStartedAt(Date.now());
        setState('recording');
      } catch {
        recording.current = undefined;
        setState('idle');
        latest.current.onRemark('chat.box.noMicrophone');
      }
    },
    tryAgain() {
      if (!unwritten.current || recording.current) return;
      const end = new AbortController();
      recording.current = { end };
      void writeUntilDone(end, unwritten.current.sound, unwritten.current.file);
    },
    addSound() {
      if (unwritten.current) latest.current.onSound(unwritten.current.file);
    },
    finish: () => recording.current?.recorder?.stop(),
    cancel() {
      letGo();
      setState('idle');
    },
  };
}

export type Recorder = ReturnType<typeof useRecorder>;
