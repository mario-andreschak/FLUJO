import { problemReportsForHistory } from '@/shared/types/execution/problemReport';
import { usageSince } from '@/backend/execution/flow/runUsage';
import type { SharedState } from '@/backend/execution/flow/types';
import type { RunRecord } from '@/shared/types/plannedExecution';

const MAX_STORED_OUTPUT_CHARS = 4096;

export interface ApprovedTerminalOutcome {
  status: 'completed' | 'capped' | 'error';
  outputText?: string;
  usage?: RunRecord['usage'];
  cappedReason?: RunRecord['cappedReason'];
  stalled?: true;
  problemReports?: RunRecord['problemReports'];
  error?: string;
}

export function deriveApprovedOutputText(state: SharedState | undefined): string | undefined {
  if (!state?.messages?.length) return undefined;
  const last = state.messages[state.messages.length - 1];
  const text =
    last && last.role === 'assistant' && typeof last.content === 'string' ? last.content : undefined;
  if (!text) return undefined;
  return text.length > MAX_STORED_OUTPUT_CHARS
    ? `${text.slice(0, MAX_STORED_OUTPUT_CHARS)}…`
    : text;
}

export function approvedTerminalOutcome(
  state: SharedState | undefined,
  dispatch?: { state: string; error?: { message?: string } },
): ApprovedTerminalOutcome {
  const dispatchOk = !dispatch || dispatch.state === 'completed';
  const status: 'completed' | 'capped' | 'error' =
    dispatchOk && state?.status === 'completed'
      ? 'completed'
      : dispatchOk && state?.status === 'capped'
        ? 'capped'
        : 'error';
  return {
    status,
    outputText: deriveApprovedOutputText(state),
    usage: state && usageSince(state.statisticsRunUsageBefore, state.usage),
    ...(status === 'capped' ? { cappedReason: state?.cappedReason ?? 'maxTurns' } : {}),
    ...(state?.stalled ? { stalled: true as const } : {}),
    ...(state?.problemReports?.length ? { problemReports: problemReportsForHistory(state.problemReports) } : {}),
    error:
      status === 'completed' || status === 'capped'
        ? undefined
        : dispatch?.error?.message
          ?? state?.lastError?.message
          ?? `Run ended with status "${state?.status ?? dispatch?.state ?? 'unknown'}" after approval`,
  };
}
