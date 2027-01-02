import { useState } from 'react';
import { flowService } from '@/frontend/services/flow';
import { AiRefusedToBuild, startVisualGeneration } from '@/frontend/services/flow/visualGeneration';
import { useLatest } from '@/frontend/hooks/useLatest';
import { draftOf, inputOf, newStart } from '@/frontend/components/automations/form/automationDraft';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import type { Flow } from '@/shared/types/flow';
import { DEFAULT_VISUAL_GENERATION_DEPTH, type LeftToDo, type StartOfBuiltAgent, type VisualGenerationEvent } from '@/shared/types/flow/visualGeneration';
import type { PlannedExecution, TriggerConfig } from '@/shared/types/plannedExecution';
import { reasonOf } from '@/frontend/utils/request';

export interface AgentWish {
  text: string;
  modelId: string;
  mayInstall: boolean;
}

/** An agent that was just built, with what was made for it and what is still to do. */
export interface Built {
  agent: Flow;
  automation?: PlannedExecution;
  /** It should start by itself, but the automation could not be made. */
  isStartMissing: boolean;
  leftToDo: LeftToDo[];
  hasProblems: boolean;
}

async function makeAutomation({ id: flowId, name }: Flow, { message, ...start }: StartOfBuiltAgent): Promise<PlannedExecution | undefined> {
  const trigger = { ...newStart(start.type), ...start } as TriggerConfig;
  const { execution } = await plannedExecutionsService.create(inputOf({ ...draftOf(), trigger, flowId, prompt: message }, name));
  return execution;
}

interface Building {
  isBusy: boolean;
  /** The names of the steps made so far. */
  steps: string[];
  failed?: string;
  /** What the AI answered, and which one it is. */
  refused?: { lastError: NormalizedChatError; modelId: string };
}

/** An AI builds an agent from what somebody wrote. It goes on while the sheet is closed, and is saved when it is done. */
export function useBuildAgent(onBuilt: (built: Built) => void) {
  const [building, setBuilding] = useState<Building>({ isBusy: false, steps: [] });
  const [controller, setController] = useState<AbortController>();
  const done = useLatest(onBuilt);

  const follow = (event: VisualGenerationEvent) => {
    if (event.type === 'step-added') setBuilding(now => ({ ...now, steps: [...now.steps, event.step.label] }));
  };
  const build = async ({ text, modelId, mayInstall }: AgentWish) => {
    const stopper = new AbortController();
    setController(stopper);
    setBuilding({ isBusy: true, steps: [] });
    try {
      const { flow, flows, rootFlowId, start, leftToDo, validation } = await startVisualGeneration({
        description: text, modelId, maxDepth: DEFAULT_VISUAL_GENERATION_DEPTH, allowInstall: mayInstall,
      }, follow, stopper.signal);
      for (const agent of [...flows.filter(({ id }) => id !== rootFlowId), flow]) {
        const saved = await flowService.addFlow(agent);
        if (!saved.success) throw new Error(saved.error);
      }
      const automation = start && await makeAutomation(flow, start);
      setBuilding({ isBusy: false, steps: [] });
      done.current({ agent: flow, automation, isStartMissing: start !== undefined && !automation, leftToDo, hasProblems: validation.errorCount > 0 });
    } catch (error) {
      setBuilding(now => ({
        ...now, isBusy: false,
        failed: stopper.signal.aborted ? undefined : reasonOf(error),
        refused: error instanceof AiRefusedToBuild ? { lastError: error.lastError, modelId } : undefined,
      }));
    }
  };
  return { ...building, build, stop: () => controller?.abort() };
}
