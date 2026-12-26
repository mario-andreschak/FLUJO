'use client';

import { UltrateamTeamView } from '@/frontend/components/Ultrateam/UltrateamTeamView';
import type { ItemProps } from '../types';

/** One AI team: its board, its members and what they write to each other. */
export default function TeamDetails({ id }: ItemProps) {
  return <UltrateamTeamView key={id} teamId={id} isUntitled />;
}
