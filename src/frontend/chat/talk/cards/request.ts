import type { TranslationKey } from '@/frontend/i18n';
import { stepLineOf, type StepSentence } from '@/shared/utils/stepLineOf';

/** What a tool does, asked before it does it. */
const questions: Partial<Record<StepSentence['key'], TranslationKey>> = {
  'chat.step.ran': 'chat.card.mayRun',
  'chat.step.ranCommand': 'chat.card.mayRun',
  'chat.step.ranScript': 'chat.card.mayRunScript',
  'chat.step.wrote': 'chat.card.mayWrite',
  'chat.step.changed': 'chat.card.mayChange',
  'chat.step.changedFiles': 'chat.card.mayChange',
  'chat.step.deleted': 'chat.card.mayDelete',
  'chat.step.deletedFiles': 'chat.card.mayDelete',
  'chat.step.opened': 'chat.card.mayOpen',
  'chat.step.openedPage': 'chat.card.mayOpen',
  'chat.step.ranWorkflow': 'chat.card.mayRunWorkflow',
  'chat.step.startedTeam': 'chat.card.mayStartTeam',
};

/** Stands first and without its name: what the tool is about. */
const subject = ['command', 'cmd', 'script', 'code', 'url', 'path', 'file_path', 'uri'];

function written(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** Everything the AI wants to give to the tool. Nothing is left out: the person decides about all of it. */
function wholeOf(args: string | undefined): string {
  if (!args?.trim()) return '';
  let given: unknown;
  try {
    given = JSON.parse(args);
  } catch {
    return args;
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return written(given);
  const entries = Object.entries(given);
  const first = subject.find(name => typeof (given as Record<string, unknown>)[name] === 'string');
  return [
    ...entries.filter(([name]) => name === first).map(([, value]) => written(value)),
    ...entries.filter(([name]) => name !== first).map(([name, value]) => `${name}: ${written(value)}`),
  ].join('\n');
}

export interface ToolRequest {
  key: TranslationKey;
  values?: Record<string, string>;
  /** The command, address or file in full, with everything else the tool gets. */
  whole: string;
}

export function toolRequestOf(toolName: string, args: string | undefined): ToolRequest {
  const whole = wholeOf(args);
  const { key } = stepLineOf({ toolName, arguments: args });
  const question = questions[key];
  if (question) return { key: question, whole };
  const [tool, app] = toolName.replace(/^mcp__/, '').split('__').reverse();
  return app
    ? { key: 'chat.card.mayUseInApp', values: { tool, app }, whole }
    : { key: 'chat.card.mayUse', values: { tool }, whole };
}
