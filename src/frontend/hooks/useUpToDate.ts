"use client";

import { useEffect } from 'react';
import { keepUpToDate } from '@/frontend/services/changes';
import type { ChangeTopic } from '@/shared/types/changes';
import { useLatest } from './useLatest';

interface Options {
  /** What is shown; another one is read at once. */
  of?: unknown;
  /** The least time between two reads. */
  apartMs?: number;
  enabled?: boolean;
  workspace?: string;
}

/**
 * Keeps what a component shows up to date without asking again and again: `read` runs now and
 * after one of the topics changed. When it fails or answers `false` it runs again a little later.
 * Without topics it runs until it worked once.
 */
export function useUpToDate(topics: readonly ChangeTopic[], read: () => unknown, { of, apartMs = 2_000, enabled = true, workspace }: Options = {}): void {
  const latest = useLatest({ topics, read });
  useEffect(() => {
    if (!enabled) return undefined;
    return keepUpToDate(() => latest.current.topics, () => latest.current.read(), apartMs, workspace);
  }, [of, apartMs, enabled, workspace, latest]);
}
