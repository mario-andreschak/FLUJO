import { useCallback, useEffect, useState } from 'react';
import { readChatTeams } from '@/frontend/components/Ultrateam/api';
import { useInterval } from '@/frontend/hooks/timing';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';

const readAgainEvery = 4_000;

export interface Alongside {
  goal?: ChatGoal;
  team?: UltrateamView;
  workflows: WorkflowRunView[];
}

const isLive = ({ status }: { status: string }) => status === 'working' || status === 'running' || status === 'paused';

async function read(chatId: string): Promise<Alongside> {
  const [goal, teams, workflows] = await Promise.all([
    chatService.getChatGoal(chatId).catch(() => null),
    readChatTeams(chatId).catch(() => []),
    workflowService.listRuns(chatId).catch(() => []),
  ]);
  return {
    ...(goal && goal.state !== 'achieved' ? { goal } : {}),
    team: teams.find(isLive),
    workflows: workflows.filter(isLive),
  };
}

/** What goes on in a chat beyond its talk. It is read again when a run begins or ends, and all the time while something goes on. */
export function useAlongside(chatId: string | undefined, run: string | undefined) {
  const [known, setKnown] = useState<{ chatId: string; facts: Alongside }>();
  const [asked, setAsked] = useState(0);
  const facts = known?.chatId === chatId ? known?.facts : undefined;

  useEffect(() => {
    if (chatId === undefined) return undefined;
    let isOver = false;
    void read(chatId).then(next => { if (!isOver) setKnown({ chatId, facts: next }); });
    return () => { isOver = true; };
  }, [chatId, run, asked]);

  const readAgain = useCallback(() => setAsked(count => count + 1), []);
  const goesOn = run !== undefined
    || (facts !== undefined && (facts.goal?.state === 'active' || facts.team !== undefined || facts.workflows.length > 0));
  useInterval(() => {
    if (document.visibilityState === 'visible') readAgain();
  }, goesOn ? readAgainEvery : null);

  return { facts, readAgain };
}
