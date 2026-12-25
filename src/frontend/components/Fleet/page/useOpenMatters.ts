import { useCallback, useMemo, useState } from 'react';
import groupBy from 'lodash/groupBy';
import { createChatPageApi } from '@/frontend/chat/api';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { Matter } from '@/shared/types/chatPage';

const NOTHING: readonly Matter[] = [];

/** What waits for the person on this computer and on each linked machine, from the one list of open matters. */
export function useOpenMatters(thisId: string | undefined): (machineId: string) => readonly Matter[] {
  const [matters, setMatters] = useState(NOTHING);
  useUpToDate(['fleet', 'chats'], async () => {
    const { matters: listed } = await createChatPageApi().needsYou();
    setMatters(listed.filter(({ answeredAt }) => answeredAt === undefined));
  });
  const byMachine = useMemo(() => groupBy(matters, ({ machine }) => machine?.id ?? thisId), [matters, thisId]);
  return useCallback((machineId) => byMachine[machineId] ?? NOTHING, [byMachine]);
}
