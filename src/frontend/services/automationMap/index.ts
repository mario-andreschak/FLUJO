import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/services/automationMap');

export class AutomationMapHttpError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = 'AutomationMapHttpError';
    this.status = status;
  }
}

export function isAutomationMapLocalOnlyError(error: unknown): boolean {
  if (error instanceof AutomationMapHttpError) return error.status === 403;
  return typeof error === 'object'
    && error !== null
    && 'status' in error
    && (error as { status?: unknown }).status === 403;
}

/** Read-only client for the unified Automation Playground graph. */
class AutomationMapService {
  async load(signal?: AbortSignal): Promise<AutomationMapResponse> {
    try {
      const response = await fetch('/api/automation-map', { signal });
      if (!response.ok) throw new AutomationMapHttpError(response.status);
      return await response.json() as AutomationMapResponse;
    } catch (error) {
      if (!signal?.aborted) log.warn('Failed to load automation map', error);
      throw error;
    }
  }
}

export const automationMapService = new AutomationMapService();
