import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';

const READ_AGAIN_MS = 60_000;
const TRY_AGAIN_MS = 10_000;

/**
 * Reads numbers for `question` and keeps them current while a person looks. The last answer stays until the next one
 * is there, together with the question it answers, so words and numbers on the page always belong together.
 */
export function useNumbers<Question, Answer>(
  question: Question,
  read: (question: Question, signal: AbortSignal) => Promise<Answer>,
) {
  const key = JSON.stringify(question);
  const latest = useLatest({ question, read });
  const [shown, setShown] = useState<{ key: string; question: Question; answer: Answer }>();
  const [failedKey, setFailedKey] = useState<string>();
  const [round, setRound] = useState(0);
  const isReading = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const { question: asked, read: readNow } = latest.current;
    isReading.current = true;
    readNow(asked, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      isReading.current = false;
      setShown({ key, question: asked, answer });
      setFailedKey(undefined);
    }, () => {
      if (controller.signal.aborted) return;
      isReading.current = false;
      setFailedKey(key);
    });
    return () => controller.abort();
  }, [key, round, latest]);

  const again = useCallback(() => {
    if (!isReading.current && document.visibilityState !== 'hidden') setRound(count => count + 1);
  }, []);
  useInterval(again, failedKey === key ? TRY_AGAIN_MS : READ_AGAIN_MS);
  useEffect(() => {
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [again]);

  const isOld = shown !== undefined && shown.key !== key;
  const hasFailed = failedKey === key;
  return { shown, isWaiting: shown?.key !== key && !hasFailed, hasFailed, isOld, again };
}
