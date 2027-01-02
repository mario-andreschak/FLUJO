import { useTheme } from '@mui/material/styles';
import { useStepColors } from '@/frontend/components/Agents/steps/stepLook';
import { HUMAN_ROUTE_HANDLES, type HumanRoute } from '@/utils/shared/humanStep';

/** What belongs to a step has the colour of its kind, and the ways after a person the colour of the answer. Every other way is plain. */
export function useWayColors() {
  const steps = useStepColors();
  const { success, error, warning } = useTheme().palette;
  const answers: Record<HumanRoute, string> = { accepted: success.main, rejected: error.main, timed_out: warning.main };
  return {
    app: steps.mcp,
    file: steps.resource,
    helper: steps.subflow,
    answer: (after: readonly HumanRoute[] | undefined) => after?.length === 1 ? answers[after[0]] : undefined,
    /** A dot has the colour of the line that can be drawn from it. */
    fromDot: (handle: string) => {
      if (handle === HUMAN_ROUTE_HANDLES.rejected) return answers.rejected;
      if (handle === HUMAN_ROUTE_HANDLES.timed_out) return answers.timed_out;
      if (handle === HUMAN_ROUTE_HANDLES.accepted) return answers.accepted;
      if (/^(process|static)-(left|right)-mcp$/.test(handle)) return steps.mcp;
      return /^process-(left|right)-resource$/.test(handle) ? steps.resource : undefined;
    },
  };
}
