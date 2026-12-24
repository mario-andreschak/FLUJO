"use client";

import { useEffect } from 'react';
import { watchChanges } from '@/frontend/services/changes';
import type { ChangeTopic } from '@/shared/types/changes';
import { useLatest } from './useLatest';

/**
 * Keeps what a component shows up to date without asking again and again: `refresh` runs after one
 * of the topics changed, at most once in `apartMs`. The component reads for itself when it starts.
 */
export function useChanges(
  topics: readonly ChangeTopic[],
  refresh: () => unknown,
  { apartMs = 2_000, enabled = true }: { apartMs?: number; enabled?: boolean } = {},
): void {
  const latest = useLatest(refresh);
  const names = topics.join(' ');
  useEffect(() => {
    if (!enabled) return undefined;
    return watchChanges(names.split(' ') as ChangeTopic[], () => latest.current(), apartMs);
  }, [names, apartMs, enabled, latest]);
}
