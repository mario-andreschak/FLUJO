import { useState } from 'react';
import { flowService } from '@/frontend/services/flow';
import { startVisualGeneration } from '@/frontend/services/flow/visualGeneration';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { Flow } from '@/shared/types/flow';
import { DEFAULT_VISUAL_GENERATION_DEPTH, type VisualGenerationEvent } from '@/shared/types/flow/visualGeneration';
import { reasonOf } from '@/frontend/utils/request';

export interface AgentWish {
  text: string;
  modelId: string;
  mayInstall: boolean;
}

interface Building {
  isBusy: boolean;
  /** The names of the steps made so far. */
  steps: string[];
  failed?: string;
}

/** An AI builds an agent from what somebody wrote. It goes on while the sheet is closed, and is saved when it is done. */
export function useBuildAgent(onBuilt: (agent: Flow) => void) {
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
      const { flow, flows, rootFlowId } = await startVisualGeneration({
        description: text, modelId, maxDepth: DEFAULT_VISUAL_GENERATION_DEPTH, allowInstall: mayInstall,
      }, follow, stopper.signal);
      for (const agent of [...flows.filter(({ id }) => id !== rootFlowId), flow]) {
        const saved = await flowService.addFlow(agent);
        if (!saved.success) throw new Error(saved.error);
      }
      setBuilding({ isBusy: false, steps: [] });
      done.current(flow);
    } catch (error) {
      setBuilding(now => ({ ...now, isBusy: false, failed: stopper.signal.aborted ? undefined : reasonOf(error) }));
    }
  };
  return { ...building, build, stop: () => controller?.abort() };
}
