import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { GoneKind, GoneThing } from '@/shared/types/gone';

const TOPIC: Record<GoneKind, readonly ChangeTopic[]> = {
  ai: ['models'], agent: ['agents'], memory: ['personas'], app: ['servers'], automation: ['automations'], machine: ['fleet'],
};

const readGone = async (address: string) => (await request<{ gone: GoneThing[] }>(address)).gone;
const NONE: string[] = [];

/** Which of several things of one kind are gone. `undefined` until that is known. */
export function useGoneOf(kind: GoneKind, ids: readonly string[]) {
  const asked = [...new Set(ids)].sort().map(id => ['id', id]);
  const { value: gone, readAgain } = useReading(asked.length ? `/api/missing?${new URLSearchParams([['kind', kind], ...asked])}` : null, readGone, TOPIC[kind]);
  return { gone, readAgain };
}

/** What is known of something that may be gone. `null`: it is here. Without an `id` nothing is asked. */
export function useGone(kind: GoneKind, id: string | null | undefined) {
  const { gone, readAgain } = useGoneOf(kind, id ? [id] : NONE);
  return { gone: gone && (gone[0] ?? null), readAgain };
}
