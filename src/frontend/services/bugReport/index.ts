import { EnhanceResult, SafeBugContext } from '@/shared/types/bugReport';
import { request } from '@/frontend/utils/request';

/**
 * Frontend service for the Bug Report feature (issue #127). Follows the standard
 * domain-service convention: a class instance with a private fetch wrapper.
 *
 * The only network call is the opt-in AI enhancement (`/api/bugs/enhance`). Model API
 * keys never touch the browser — the enhancement runs entirely backend-side.
 */
class BugReportService {
  /**
   * Ask the backend to polish/classify a draft bug report with a user-selected model.
   * Fails soft server-side: on model error the original text is returned with
   * `enhanced: false`, so the caller can always proceed.
   */
  async enhance(params: {
    modelId: string;
    title: string;
    description: string;
    context: SafeBugContext;
  }): Promise<EnhanceResult> {
    return request('/api/bugs/enhance', 'POST', params);
  }
}

export const bugReportService = new BugReportService();
