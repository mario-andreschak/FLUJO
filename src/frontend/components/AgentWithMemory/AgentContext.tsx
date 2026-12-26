"use client";

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import type { PersonaDetail } from '@/frontend/services/personas';
import { trashService } from '@/frontend/services/trash';
import type { TrashEntry } from '@/shared/types/trash';
import { agentHref, type AgentPlace } from './agentPlace';
import type { LoadedAgent } from './useAgent';

export interface UndoOffer {
  name?: string;
  message: string;
  run: () => Promise<unknown>;
}

export interface Problem {
  cause: unknown;
  action: () => Promise<unknown>;
  undo?: UndoOffer;
}

interface AgentPageValue extends Pick<LoadedAgent, 'change' | 'reload' | 'alsoRead' | 'showEndedTasks'> {
  id: string;
  detail: PersonaDetail;
  /** For a button: does it at once, offers Undo, and a failure is said at the top of the page with "Try again". */
  act: (action: () => Promise<unknown>, undo?: UndoOffer) => Promise<boolean>;
  offerUndo: (undo: UndoOffer) => void;
  /** Undo for something that went into the trash. */
  bringBack: (entry: TrashEntry) => Promise<unknown>;
  hrefTo: (place: AgentPlace) => string;
}

const AgentContext = createContext<AgentPageValue | null>(null);

export function useAgentPage(): AgentPageValue {
  const value = useContext(AgentContext);
  if (!value) throw new Error('useAgentPage needs an AgentProvider');
  return value;
}

export interface AgentFeedback {
  problem: Problem | null;
  forgetProblem: () => void;
  undoItems: UndoToastItem[];
  dismissUndo: (id: string) => void;
  act: AgentPageValue['act'];
  offerUndo: AgentPageValue['offerUndo'];
}

export function useAgentFeedback(change: LoadedAgent['change']): AgentFeedback {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [offers, setOffers] = useState<(UndoOffer & { id: string })[]>([]);
  const dismissUndo = useCallback((id: string) => setOffers((current) => current.filter((offer) => offer.id !== id)), []);
  const offerUndo = useCallback((undo: UndoOffer) => setOffers((current) => [...current, { ...undo, id: uuidv4() }]), []);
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
  const undoItems = useMemo(() => offers.map(({ id, name, message, run }) => ({
    id,
    name,
    message,
    onUndo: () => {
      dismissUndo(id);
      void act(run);
    },
  })), [act, dismissUndo, offers]);
  return { problem, forgetProblem: () => setProblem(null), undoItems, dismissUndo, act, offerUndo };
}

export function AgentProvider({ detail, change, reload, alsoRead, showEndedTasks, act, offerUndo, children }: Pick<
  AgentPageValue, 'detail' | 'change' | 'reload' | 'alsoRead' | 'showEndedTasks' | 'act' | 'offerUndo'
> & { children: React.ReactNode }) {
  const id = detail.persona.id;
  const value = useMemo(() => ({
    id, detail, change, reload, alsoRead, showEndedTasks, act, offerUndo,
    bringBack: (entry: TrashEntry) => trashService.restore(entry.id),
    hrefTo: (place: AgentPlace) => agentHref(id, place),
  }), [act, alsoRead, change, detail, id, offerUndo, reload, showEndedTasks]);
  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}
