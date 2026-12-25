import type { AppProblem } from '@/shared/types/execution/errors';
import type { ExecutionError } from './errors';

interface Step { name: string; agentId: string }

const WORDS: Record<AppProblem['kind'], (app: string, step: string, said: string) => string> = {
  'app-missing': (app, step) => `The app "${app}" is missing. Choose another app in the step "${step}", or add "${app}" again.`,
  'app-off': (app, step) => `The app "${app}" is switched off. Switch it on, or choose another app in the step "${step}".`,
  'app-silent': (app, _step, said) => `The app "${app}" does not answer. ${said}`,
};
const isAppProblem = (code: string): code is AppProblem['kind'] => code in WORDS;

/** Ends a step that cannot have one of its apps, with a sentence for the person. */
export function appUnavailable(error: ExecutionError, step: Step): Error {
  const kind = isAppProblem(error.code) ? error.code : 'app-silent';
  const problem: AppProblem = { kind, app: 'serverName' in error ? error.serverName : '', agentId: step.agentId };
  const message = WORDS[kind](problem.app, step.name, error.message);
  return Object.assign(new Error(message), { details: { message, type: 'app_error', code: kind, status: 409, app: problem } });
}
