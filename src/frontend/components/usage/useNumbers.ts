import { useCallback, useEffect, useRef, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';

const READS_APART_MS = 10_000;

/**
 * Reads numbers for `question` and keeps them current while a person looks. The last answer stays until the next one
 * is there, together with the question it answers, so words and numbers on the page always belong together.
 */
export function useNumbers<Question, Answer>(
  question: Question,
  read: (question: Question, signal: AbortSignal) => Promise<Answer>,
) {
  const key = JSON.stringify(question);
  const [shown, setShown] = useState<{ key: string; question: Question; answer: Answer }>();
  const [failed, setFailed] = useState<{ key: string; failure: unknown }>();
  const reading = useRef<AbortController>(undefined);

  const again = useCallback(async () => {
    reading.current?.abort();
    const { signal } = reading.current = new AbortController();
    try {
      const answer = await read(question, signal);
      if (signal.aborted) return true;
      setShown({ key, question, answer });
      setFailed(undefined);
      return true;
    } catch (failure) {
      if (!signal.aborted) setFailed({ key, failure });
      return signal.aborted;
    }
  }, [key, question, read]);
  useUpToDate(['usage'], again, { of: key, apartMs: READS_APART_MS });
  useEffect(() => () => reading.current?.abort(), []);

  const failure = failed?.key === key ? failed.failure : undefined;
  return { shown, isWaiting: shown?.key !== key && !failure, failure, again };
}
