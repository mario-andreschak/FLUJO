"use client";

import { useState } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { request } from '@/frontend/utils/request';
import type { VersionAction, VersionNews } from '@/shared/types/newVersions';

const ADDRESS = '/api/update';

/** What FLUJO knows about newer versions, and how renewing it goes. */
export function useVersionNews() {
  const reading = useReading<VersionNews>(ADDRESS, request, ['versions']);
  const { value: news, failure, show, readAgain } = reading;
  const [doing, setDoing] = useState<VersionAction>();
  const [notDone, setNotDone] = useState<VersionAction>();
  const isRenewing = Boolean(news?.renewal);
  useUpToDate(['chats'], readAgain, { enabled: isRenewing });

  const act = async (action: VersionAction, on?: boolean) => {
    setDoing(action);
    setNotDone(undefined);
    try {
      show(await request<VersionNews>(ADDRESS, 'POST', { action, on }));
    } catch {
      setNotDone(action);
    }
    setDoing(undefined);
  };

  return { reading, isAway: isRenewing && Boolean(failure), act, doing, notDone };
}

/** The news, and what is being done about them. */
export type KnownNews = Omit<ReturnType<typeof useVersionNews>, 'reading'> & { news: VersionNews };
