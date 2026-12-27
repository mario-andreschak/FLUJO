import { useCallback } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { DataFolderNews, HowFolder } from '@/shared/types/dataFolder';

const ADDRESS = '/api/data-folder';
const TOPICS: readonly ChangeTopic[] = ['versions'];

type Wish = { folder: string; how: HowFolder } | { action: 'open' | 'stop' | 'known' };

/** Where the data lies, and what the person can do with that folder. */
export function useDataFolder(isWanted = true) {
  const reading = useReading<DataFolderNews>(isWanted ? ADDRESS : null, request, TOPICS);
  const { show } = reading;
  const act = useCallback(async (wish: Wish) => show(await request<DataFolderNews>(ADDRESS, 'POST', wish)), [show]);
  return { reading, act };
}

export const lookedAt = (folder: string) => `${ADDRESS}?look=${encodeURIComponent(folder)}`;
