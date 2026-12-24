import { useCallback, useEffect, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';

const TRY_AGAIN_MS = 5_000;

export class SettingsApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'SettingsApiError';
  }
}

export async function request<Answer>(address: string, method = 'GET', body?: unknown): Promise<Answer> {
  const response = await fetch(address, {
    method,
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (!response.ok) throw new SettingsApiError(answer.error ?? `HTTP ${response.status}`, response.status, answer.code);
  return answer as Answer;
}

export interface Reading<Answer> {
  value: Answer | undefined;
  /** The last try did not work. The next one follows by itself. */
  failed: boolean;
  show: (value: Answer) => void;
  readAgain: () => Promise<void>;
}

/** What FLUJO has at `address`, asked for until there is an answer. */
export function useReading<Answer>(address: string): Reading<Answer> {
  const [value, setValue] = useState<Answer>();
  const [failed, setFailed] = useState(false);
  const readAgain = useCallback(() => request<Answer>(address).then(
    (answer) => {
      setValue(answer);
      setFailed(false);
    },
    () => setFailed(true),
  ), [address]);
  useEffect(() => { void readAgain(); }, [readAgain]);
  useInterval(() => void readAgain(), failed ? TRY_AGAIN_MS : null);
  return { value, failed, show: setValue, readAgain };
}
