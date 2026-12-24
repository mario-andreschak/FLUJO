import { useCallback, useEffect, useState } from 'react';
import { readChatTeams } from '@/frontend/components/Ultrateam/api';
import { useInterval } from '@/frontend/hooks/timing';
import { chatService } from '@/frontend/services/chat';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { isRefusal, statusOf } from '../store/asking';

const readAgainEvery = 4_000;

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
 * What goes on in a chat beyond its talk. It is read again when a run begins or ends, and all the time while something
 * goes on. A part the server does not answer for stays as it was, and is asked for until there is an answer.
 */
export function useAlongside(chatId: string | undefined, run: string | undefined) {
  const [known, setKnown] = useState<{ chatId: string; facts: Alongside; isWhole: boolean }>();
  const [asked, setAsked] = useState(0);
  const ofChat = known?.chatId === chatId ? known : undefined;
  const facts = ofChat?.facts;

  useEffect(() => {
    if (chatId === undefined) return undefined;
    let isOver = false;
    void read(chatId).then(({ facts: news, isWhole }) => {
      if (isOver) return;
      setKnown(last => ({ chatId, facts: { ...(last?.chatId === chatId ? last.facts : nothing), ...news }, isWhole }));
    });
    return () => { isOver = true; };
  }, [chatId, run, asked]);

  const readAgain = useCallback(() => setAsked(count => count + 1), []);
  const goesOn = run !== undefined || ofChat?.isWhole === false
    || (facts !== undefined && (facts.goal?.state === 'active' || facts.team !== undefined || facts.workflows.length > 0));
  useInterval(() => {
    if (document.visibilityState === 'visible') readAgain();
  }, goesOn ? readAgainEvery : null);

  return { facts, readAgain };
}
