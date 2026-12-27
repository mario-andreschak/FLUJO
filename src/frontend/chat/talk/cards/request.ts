import type { TranslationKey } from '@/frontend/i18n';
import type { Translator } from '@/frontend/i18n/core';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import type { MatterOptions } from '@/shared/types/chatPage';
import type { UltrateamStartRequest } from '@/shared/types/ultrateam';
import { innerCall, stepLineOf, type StepSentence } from '@/shared/utils/stepLineOf';
import { parseWorkflowScript } from '@/shared/workflowScript';

/** What a tool does, asked before it does it. */
const questions: Partial<Record<StepSentence['key'], TranslationKey>> = {
  'chat.step.ran': 'chat.card.mayRun',
  'chat.step.ranCommand': 'chat.card.mayRun',
  'chat.step.ranScript': 'chat.card.mayRunScript',
  'chat.step.wrote': 'chat.card.mayWrite',
  'chat.step.changed': 'chat.card.mayChange',
  'chat.step.changedFiles': 'chat.card.mayChange',
  'chat.step.createdFolder': 'chat.card.mayCreateFolder',
  'chat.step.createdFolders': 'chat.card.mayCreateFolder',
  'chat.step.deleted': 'chat.card.mayDelete',
  'chat.step.deletedFiles': 'chat.card.mayDelete',
  'chat.step.opened': 'chat.card.mayOpen',
  'chat.step.openedPage': 'chat.card.mayOpen',
  'chat.step.ranWorkflow': 'chat.card.mayRunWorkflow',
  'chat.step.startedTeam': 'chat.card.mayStartTeam',
  'chat.step.askedHelper': 'chat.card.mayAskHelper',
  'chat.step.askedNamedHelper': 'chat.card.mayAskNamedHelper',
};

export function questionForAction({ key, values }: StepSentence): { key: TranslationKey; values?: Record<string, string> } | undefined {
  const question = questions[key];
  if (question) return { key: question, values };
  if (key === 'chat.step.usedInApp') return { key: 'chat.card.mayUseInApp', values };
  if (key === 'chat.step.used') return { key: 'chat.card.mayUse', values };
  return undefined;
}

/** Stands first and without its name: what the tool is about. */
const subject = ['command', 'cmd', 'script', 'code', 'url', 'path', 'file_path', 'uri'];

function written(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function givenIn(args: string | undefined): unknown {
  try {
    return JSON.parse(args ?? '');
  } catch {
    return args ?? '';
  }
}

/** Everything the AI wants to give to the tool. Nothing is left out: the person decides about all of it. */
function wholeOf(given: unknown): string {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return written(given).trim();
  const entries = Object.entries(given);
  const first = subject.find(name => typeof (given as Record<string, unknown>)[name] === 'string');
  return [
    ...entries.filter(([name]) => name === first).map(([, value]) => written(value)),
    ...entries.filter(([name]) => name !== first).map(([name, value]) => `${name}: ${written(value)}`),
  ].join('\n');
}

/** Work with several helpers, the way a person reads it. */
export interface Plan {
  name?: string;
  about?: string;
  parts: ReadonlyArray<{ name: string; about?: string; role?: TranslationKey }>;
}

const roles: Record<string, TranslationKey | undefined> = {
  lead: 'ultrateam.role.lead', builder: 'ultrateam.role.builder', reviewer: 'ultrateam.role.reviewer',
};

function planOf(key: StepSentence['key'], given: unknown): Plan | undefined {
  if (key === 'chat.step.ranWorkflow') {
    const workflow = parseWorkflowScript((given as { script?: unknown } | null)?.script);
    if (!workflow.ok) return undefined;
    const { name, description, phases = [] } = workflow.meta;
    return { name, about: description, parts: phases.map(({ title, detail }) => ({ name: title, about: detail })) };
  }
  if (key === 'chat.step.startedTeam') {
    const { goal, members } = (given ?? {}) as Partial<UltrateamStartRequest>;
    if (typeof goal !== 'string' || !Array.isArray(members)) return undefined;
    return {
      about: goal,
      parts: members.map(({ name, role, instructions }) => ({
        name: String(name), role: roles[role], about: instructions,
      })),
    };
  }
  return undefined;
}

export interface ToolRequest {
  key: TranslationKey;
  values?: Record<string, string>;
  /** What a tool of FLUJO's own app gets, also when the call goes through another one. */
  given: Record<string, unknown>;
  /** The app that does it with the name of its tool, where the question does not say it. */
  by?: string;
  plan?: Plan;
  /** The command, address or file in full, with everything else the tool gets. */
  whole: string;
}

function partsOf(toolName: string): string[] {
  return toolName.replace(/^mcp__/, '').split('__');
}

const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

type ToolCall = MatterOptions['approval'];

/** The tool with the app it belongs to in front of it. */
export function toolWithApp({ tool, app, baseName }: ToolCall, t: Translator): string {
  const parts = partsOf(tool);
  if (app) return [appNameInWords(app, t, baseName), ...parts].join(' · ');
  return parts.length > 1 ? [appNameInWords(parts[0], t), ...parts.slice(1)].join(' · ') : tool;
}

export function toolRequestOf(call: ToolCall, t: Translator): ToolRequest {
  const { tool: toolName, arguments: args } = call;
  const given = givenIn(innerCall({ toolName, arguments: args }).arguments);
  const base = { whole: wholeOf(given), given: fieldsOf(given) };
  const appShownAs = call.app && appNameInWords(call.app, t, call.baseName);
  const action = stepLineOf({ toolName, app: call.app, appShownAs, arguments: args, helperName: call.asks?.helper });
  const question = questionForAction(action);
  const [tool, rawApp = call.app] = partsOf(toolName).reverse();
  const app = rawApp && appNameInWords(rawApp, t, rawApp === call.app ? call.baseName : undefined);
  if (question) return { ...base, ...question, plan: planOf(action.key, given), by: app && toolWithApp(call, t) };
  return app
    ? { ...base, key: 'chat.card.mayUseInApp', values: { tool, app } }
    : { ...base, key: 'chat.card.mayUse', values: { tool } };
}
