import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import type { AppProblem } from '@/shared/types/execution/errors';
import type { ExecutionError } from './errors';

/** Ends a step whose apps could not be prepared. When one app is the reason, a sentence for the person names it, unless the person may not start it. */
export function appUnavailable(error: ExecutionError, agentId: string): Error {
  if (error.details?.code === HOST_ACCESS_REQUIRED) return Object.assign(new Error(error.message), { details: error.details });
  const app = 'serverName' in error ? error.serverName : '';
  if (!app) return new Error(error.message);
  const problem: AppProblem = { kind: 'app-silent', app, agentId };
  const message = `The app "${app}" does not answer. ${error.message}`;
  return Object.assign(new Error(message), { details: { message, type: 'app_error', code: problem.kind, status: 409, app: problem } });
}
