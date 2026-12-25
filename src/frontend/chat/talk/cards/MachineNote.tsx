'use client';

import FleetRunNote, { FLEET_NOTICES_SAID_ONCE } from '@/frontend/components/Chat/FleetRunNote';
import type { FleetRunInfo } from '@/shared/fleetModels';
import type { ChatPageState } from '../../store';
import { useChatStore } from '../../store/react';

function wasSaidBefore(state: ChatPageState, chatId: string, { machineId, notice }: FleetRunInfo, since: number): boolean {
  if (!notice || !FLEET_NOTICES_SAID_ONCE.has(notice)) return false;
  return state.chats.get(chatId)?.pages.some(({ messages }) => messages.some(({ fleetRun, timestamp }) =>
    timestamp < since && fleetRun?.notice === notice && fleetRun.machineId === machineId)) ?? false;
}

/** Which machine answered, and the way to the chat there. What is so on that machine all the time is said once. */
export function MachineNote({ chatId, run, since }: { chatId: string; run: FleetRunInfo; since: number }) {
  return <FleetRunNote run={run} showNotice={!useChatStore(state => wasSaidBefore(state, chatId, run, since))} />;
}
