'use client';

import { useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { ChangeTopic } from '@/shared/types/changes';
import { keepDashboard, onDashboard, tileOf } from './dashboard';
import { useAppViews } from './useAppViews';

const NOTHING: readonly ChangeTopic[] = [];

/** Nothing is drawn: the tiles of this window and the ones the server has stay the same. */
export function KeptDashboard() {
  const [{ read, save }] = useState(keepDashboard);
  const tiles = useAppViews(({ views }) => onDashboard(views));
  useUpToDate(['dashboard'], read);
  useUpToDate(NOTHING, save, { of: JSON.stringify(tiles.map(tileOf)) });
  return null;
}
