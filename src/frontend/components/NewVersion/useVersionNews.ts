"use client";

import { useEffect, useState } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { useTimeout } from '@/frontend/hooks/timing';
import { answeredBy } from '@/frontend/services/pageBuild';
import { request } from '@/frontend/utils/request';
import type { VersionAction, VersionNews } from '@/shared/types/newVersions';

const ADDRESS = '/api/update';
const LOOK_AGAIN_MS = 2_000;

/** What FLUJO knows about newer versions. While it renews itself, this follows along until it answers again. */
export function useVersionNews() {
  const { value: news, failure, show, readAgain } = useReading<VersionNews>(ADDRESS);
  const [doing, setDoing] = useState<VersionAction>();
  const [notDone, setNotDone] = useState<VersionAction>();
  const [looks, setLooks] = useState(0);
  const renewal = news?.renewal;

  useTimeout(() => {
    void readAgain().finally(() => setLooks((count) => count + 1));
  }, renewal ? LOOK_AGAIN_MS : null, looks);

  useEffect(() => {
    if (news) answeredBy(news.build);
  }, [news]);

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

  return { news, isAway: Boolean(renewal && failure), show, act, doing, notDone };
}

export type VersionNewsReading = ReturnType<typeof useVersionNews>;
