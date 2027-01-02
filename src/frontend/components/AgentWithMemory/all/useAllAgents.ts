import { useCallback, useState } from 'react';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { personasService } from '@/frontend/services/personas';
import { readPersonaOverview } from '@/frontend/services/personas/overview';
import { warnBeforeLeaving } from '@/frontend/services/personas/unsavedValues';
import type { ChangeTopic } from '@/shared/types/changes';
import { AGENT_GROUPS, type AgentGroup, type PersonaCreationDraft, type PersonaOverview } from '@/shared/types/enduringAgent';
import { ALL_AGENTS } from '../agentPlace';

const TOPICS: readonly ChangeTopic[] = ['personas', 'chats', 'automations'];
const AT_ONCE = 24;
const TYPING_PAUSE_MS = 200;

/** Which of them are shown stands in the address. */
export function useAllAgentsAddress() {
  const { params, goTo, replace } = usePageAddress(ALL_AGENTS);
  return {
    group: AGENT_GROUPS.find((name) => name === params.get('show')),
    search: params.get('search') ?? '',
    showGroup: (group?: AgentGroup) => goTo({ show: group ?? null }),
    lookFor: (search: string) => replace({ search: search || null }),
    showAll: () => goTo({ show: null, search: null }),
  };
}

export interface AllAgents {
  /** Names what was asked for, so other ones may take the place of these at once. */
  of: string;
  overview: PersonaOverview;
  unfinished: PersonaCreationDraft[];
}

/** What was read stays until the answer to another question is there. */
export function useAllAgents({ group, search }: { group?: AgentGroup; search: string }) {
  const [wanted, setWanted] = useState({ of: '', show: AT_ONCE });
  const [read, setRead] = useState<AllAgents>();
  const [failure, setFailure] = useState<unknown>();
  const words = useDebouncedValue(search, TYPING_PAUSE_MS);
  const asked = JSON.stringify([group, words]);
  const show = wanted.of === asked ? wanted.show : AT_ONCE;
  const of = JSON.stringify([asked, show]);
  const { readNow } = useFreshRead(
    async () => {
      const [overview, unfinished] = await Promise.all([readPersonaOverview({ group, search: words, show }), personasService.listDrafts()]);
      return { of, overview, unfinished };
    },
    (news) => { setRead(news); setFailure(undefined); },
    setFailure,
  );
  useUpToDate(TOPICS, readNow, { of });
  const change = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    const allowLeaving = warnBeforeLeaving();
    try {
      return await action();
    } finally {
      allowLeaving();
      await readNow();
    }
  }, [readNow]);
  return {
    read,
    failure,
    readAgain: readNow,
    change,
    /** Nothing while more of them are on their way. */
    showMore: read?.of === of ? () => setWanted({ of: asked, show: show + AT_ONCE }) : null,
  };
}
