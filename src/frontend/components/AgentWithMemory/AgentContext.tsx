"use client";

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import type { PersonaDetail } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import type { AgentState, PersonaCard } from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { agentState } from '@/shared/utils/agentWork';
import { agentHref, type AgentPlace } from './agentPlace';
import type { LoadedAgent } from './useAgent';

export interface UndoOffer {
  message: string;
  run: () => Promise<unknown>;
}

export interface Problem {
  cause: unknown;
  action: () => Promise<unknown>;
  undo?: UndoOffer;
}

/** One agent, on its page or on its card among all the others, and what the buttons there do with it. */
interface ThisAgent extends Pick<LoadedAgent, 'change'> {
  id: string;
  persona: PersonaCard['persona'];
  state: AgentState;
  /** For a button: does it at once, offers Undo, and a failure is said at the top of the page or card with "Try again". */
  act: (action: () => Promise<unknown>, undo?: UndoOffer) => Promise<boolean>;
  offerUndo: (undo: UndoOffer) => void;
  /** Undo for something that went into the trash. */
  bringBack: (entry: TrashEntry) => Promise<unknown>;
  hrefTo: (place: AgentPlace) => string;
}

interface AgentPageValue extends ThisAgent, Pick<LoadedAgent, 'reload' | 'alsoRead' | 'showEndedTasks'> {
  detail: PersonaDetail;
}

const AgentContext = createContext<ThisAgent | null>(null);
const PageContext = createContext<Omit<AgentPageValue, keyof ThisAgent> | null>(null);

export function useThisAgent(): ThisAgent {
  const value = useContext(AgentContext);
  if (!value) throw new Error('useThisAgent needs an AgentProvider or an AgentCardProvider');
  return value;
}

/** Everything about the agent whose page is open. */
export function useAgentPage(): AgentPageValue {
  const agent = useThisAgent();
  const page = useContext(PageContext);
  if (!page) throw new Error('useAgentPage needs an AgentProvider');
  return useMemo(() => ({ ...agent, ...page }), [agent, page]);
}

export interface AgentFeedback {
  problem: Problem | null;
  forgetProblem: () => void;
  undoItems: UndoToastItem[];
  dismissUndo: (id: string) => void;
  act: ThisAgent['act'];
  offerUndo: ThisAgent['offerUndo'];
}

/** With `offerElsewhere` somebody else shows Undo, so it stays when the place where it was offered is gone. */
export function useAgentFeedback(change: LoadedAgent['change'], offerElsewhere?: ThisAgent['offerUndo']): AgentFeedback {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [offers, setOffers] = useState<(UndoOffer & { id: string })[]>([]);
  const dismissUndo = useCallback((id: string) => setOffers((current) => current.filter((offer) => offer.id !== id)), []);
  const offerHere = useCallback((undo: UndoOffer) => setOffers((current) => [...current, { ...undo, id: uuidv4() }]), []);
  const offerUndo = offerElsewhere ?? offerHere;
  const act = useCallback(async (action: () => Promise<unknown>, undo?: UndoOffer): Promise<boolean> => {
    setProblem(null);
    try {
      await change(action);
      if (undo) offerUndo(undo);
      return true;
    } catch (cause) {
      setProblem({ cause, action, undo });
      return false;
    }
  }, [change, offerUndo]);
  const undoItems = useMemo(() => offers.map(({ id, message, run }) => ({
    id,
    message,
    onUndo: () => {
      dismissUndo(id);
      void act(run);
    },
  })), [act, dismissUndo, offers]);
  return { problem, forgetProblem: () => setProblem(null), undoItems, dismissUndo, act, offerUndo };
}

type AgentCardProviderProps = Pick<ThisAgent, 'persona' | 'state' | 'change' | 'act' | 'offerUndo'> & {
  /** Where the page of the agent leads back to. */
  from?: AgentPlace['from'];
  children: React.ReactNode;
};

export function AgentCardProvider({ persona, state, change, act, offerUndo, from, children }: AgentCardProviderProps) {
  const { id } = persona;
  const value = useMemo(() => ({
    id, persona, state, change, act, offerUndo,
    bringBack: (entry: TrashEntry) => trashService.restore(entry.id),
    hrefTo: (place: AgentPlace) => agentHref(id, { from, ...place }),
  }), [act, change, from, id, offerUndo, persona, state]);
  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}

export function AgentProvider({ detail, reload, alsoRead, showEndedTasks, ...agent }: Omit<AgentCardProviderProps, 'persona' | 'state'> & Pick<
  AgentPageValue, 'detail' | 'reload' | 'alsoRead' | 'showEndedTasks'
>) {
  const page = useMemo(() => ({ detail, reload, alsoRead, showEndedTasks }), [alsoRead, detail, reload, showEndedTasks]);
  return (
    <PageContext.Provider value={page}>
      <AgentCardProvider {...agent} persona={detail.persona} state={agentState(detail)} />
    </PageContext.Provider>
  );
}
