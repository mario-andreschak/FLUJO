import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { createLogger } from '@/utils/logger';
import { answerOf } from '@/frontend/utils/request';

const log = createLogger('frontend/services/automationMap');

/** Read-only client for the unified Automation Playground graph. */
class AutomationMapService {
  async load(signal?: AbortSignal): Promise<AutomationMapResponse> {
    try {
      const response = await fetch('/api/automation-map', { signal });
      return await answerOf<AutomationMapResponse>(response);
    } catch (error) {
      if (!signal?.aborted) log.warn('Failed to load automation map', error);
      throw error;
    }
  }
}

export const automationMapService = new AutomationMapService();
