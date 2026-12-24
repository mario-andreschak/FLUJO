'use client';

import { UltrateamTeamView } from '@/frontend/components/Ultrateam/UltrateamTeamView';
import type { ItemProps } from '../types';
import { useChangesOf } from '../useServerCopy';

/** One AI team: its members, its board and what they write to each other. */
export default function TeamDetails({ chatId, id }: ItemProps) {
  const version = useChangesOf(chatId, 'team');
  return <UltrateamTeamView teamId={id} host={{ version }} />;
}
