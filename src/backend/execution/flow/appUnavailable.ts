import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import type { AppProblem } from '@/shared/types/execution/errors';
import type { ExecutionError } from './errors';

interface Step { name: string; agentId: string }

const WORDS: Record<AppProblem['kind'], (app: string, step: string, said: string) => string> = {
  'app-missing': (app, step) => `The app "${app}" is missing. Choose another app in the step "${step}", or add "${app}" again.`,
  'app-off': (app, step) => `The app "${app}" is switched off. Switch it on, or choose another app in the step "${step}".`,
  'app-signed-out': (app) => `The app "${app}" is signed out. Open it and sign in again.`,
  'app-silent': (app, _step, said) => `The app "${app}" does not answer. ${said}`,
};
const isAppProblem = (code: string): code is AppProblem['kind'] => code in WORDS;

/** Ends a step that cannot have its apps. When one app is the reason, a sentence for the person names it, unless the person may not start it. */
export function appUnavailable(error: ExecutionError, step: Step): Error {
  if (error.details?.code === HOST_ACCESS_REQUIRED) return Object.assign(new Error(error.message), { details: error.details });
  const app = 'serverName' in error ? error.serverName : '';
  if (!app) return new Error(error.message);
  const kind = isAppProblem(error.code) ? error.code : 'app-silent';
  const problem: AppProblem = { kind, app, agentId: step.agentId };
  const message = WORDS[kind](app, step.name, error.message);
  return Object.assign(new Error(message), { details: { message, type: 'app_error', code: kind, status: 409, app: problem } });
}
