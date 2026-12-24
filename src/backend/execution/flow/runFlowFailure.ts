import type { SharedState } from './types';

export function parkRunForPendingInput(state: SharedState, durabilityFailure: boolean): boolean {
  if (state.isCancelled || !state.pendingInputs?.length || durabilityFailure) return false;
  state.pendingInputParkRequestedAt ??= Date.now();
  state.status = 'waiting';
  state.lastResponse = undefined;
  state.lastError = undefined;
  state.errorEventEmitted = false;
  return true;
}

export function runLoopFailureResponse(error: unknown): NonNullable<SharedState['lastResponse']> {
  const details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
    errorDetails: error instanceof Error
      ? {
          name: error.name,
          message: error.message,
          stack: error.stack,
          ...(details && typeof details === 'object' ? details : {}),
        }
      : undefined,
  };
}
