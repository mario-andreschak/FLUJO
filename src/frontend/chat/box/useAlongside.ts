import { useCallback, useRef, useState } from 'react';
import { readChatTeams } from '@/frontend/components/Ultrateam/api';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { isRefusal, statusOf } from '../store/asking';

export interface Alongside {
  goal?: ChatGoal;
  team?: UltrateamView;
  workflows: WorkflowRunView[];
}

const nothing: Alongside = { workflows: [] };
const isLive = ({ status }: { status: string }) => status === 'working' || status === 'running' || status === 'paused';

/** Nothing when the server did not answer or broke down. A no is an answer: this chat has no such part. */
async function answerOf<Part>(asked: Promise<Part>, none: Part): Promise<{ part: Part } | undefined> {
  try {
    return { part: await asked };
  } catch (error) {
    return isRefusal(error) && statusOf(error)! < 500 ? { part: none } : undefined;
  }
}

async function read(chatId: string) {
  const [goal, teams, workflows] = await Promise.all([
    answerOf(chatService.getChatGoal(chatId), null),
    answerOf(readChatTeams(chatId), []),
    answerOf(workflowService.listRuns(chatId), []),
  ]);
  return {
    facts: {
      ...(goal && { goal: goal.part && goal.part.state !== 'achieved' ? goal.part : undefined }),
      ...(teams && { team: teams.part.find(isLive) }),
      ...(workflows && { workflows: workflows.part.filter(isLive) }),
    },
    isWhole: Boolean(goal && teams && workflows),
  };
}

/**
 * What goes on in a chat beyond its talk. It is read again when a run begins or ends, and when a goal, a team or a
 * workflow changed. A part the server does not answer for stays as it was, and is asked for until there is an answer.
 */
export function useAlongside(chatId: string | undefined, run: string | undefined) {
  const [known, setKnown] = useState<{ chatId: string; facts: Alongside }>();
  const lastRead = useRef(0);

  const readAgain = useCallback(async () => {
    if (chatId === undefined) return true;
    const thisRead = ++lastRead.current;
    const { facts: news, isWhole } = await read(chatId);
    if (thisRead !== lastRead.current) return true;
    setKnown(last => ({ chatId, facts: { ...(last?.chatId === chatId ? last.facts : nothing), ...news } }));
    return isWhole;
  }, [chatId]);

  useUpToDate(['goals', 'teams', 'workflows'], readAgain, { of: `${chatId} ${run}`, enabled: chatId !== undefined });

  return { facts: known?.chatId === chatId ? known?.facts : undefined, readAgain };
}
