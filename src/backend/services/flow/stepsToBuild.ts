import omit from 'lodash/omit';
import pick from 'lodash/pick';
import { STEP_KINDS, type StepKind } from '@/shared/types/flow/stepKinds';
import type { FlowSpecNode } from '@/utils/shared/flowSpecCompiler';
import { SIMPLE_FLOW_SPEC_SCHEMA } from '@/utils/shared/simpleFlowSpec';

type Settings = Omit<Partial<FlowSpecNode>, 'key' | 'type' | 'label'>;

interface StepToBuild {
  /** What the step does, and what its task says. */
  about: string;
  /** What the building AI may set besides the task, as JSON Schema properties. */
  settings: Record<string, object>;
  /** The task and what always belongs to such a step. */
  node: (task: string, settings: Settings) => Settings;
}

/** Every kind of step the editor offers, for the AI that builds agents. A new kind does not compile until it stands here. */
const STEPS_TO_BUILD: Record<StepKind, StepToBuild> = {
  process: {
    about: 'An AI does what the task says.',
    settings: {
      model: { type: 'string', description: 'Id of the AI for this step, from AVAILABLE MODELS. Leave it out for the default AI.' },
    },
    node: task => ({ description: task, prompt: task, inputMode: 'full-history', outputMode: 'latest-message' }),
  },
  human: {
    about: 'The run waits for a person: for an OK (mode approval), for answers (mode input, with fields) or for a changed text (mode edit). The task is the question the person reads. The person sees the answer of the step before.',
    settings: omit(SIMPLE_FLOW_SPEC_SCHEMA.properties.steps.items.properties.human.properties, ['prompt']),
    node: task => ({ mode: 'approval', prompt: task }),
  },
  subflow: {
    about: 'Gives the task to another saved agent of the person. For a new helper use create_agent instead.',
    settings: { flow: { type: 'string', description: 'Id or name of an agent from EXISTING FLOWS.' } },
    node: task => ({ description: task, prompt: task, inputMode: 'full-history', outputMode: 'final-only' }),
  },
  static: {
    about: 'Always does the same without an AI. The task says in a few words what for.',
    settings: {
      entries: {
        type: 'array',
        minItems: 1,
        items: {
          anyOf: [
            {
              type: 'object',
              required: ['kind', 'role', 'content'],
              properties: {
                kind: { type: 'string', const: 'message' },
                role: { type: 'string', enum: ['system', 'user', 'assistant'] },
                content: { type: 'string' },
              },
            },
            {
              type: 'object',
              required: ['kind', 'executionMode', 'serverName', 'toolName', 'argumentsJson', 'result'],
              properties: {
                kind: { type: 'string', const: 'toolCall' },
                executionMode: { type: 'string', const: 'real' },
                serverName: { type: 'string', description: 'App from AVAILABLE MCP SERVERS.' },
                toolName: { type: 'string', description: 'Exact name of a tool of this app.' },
                argumentsJson: { type: 'string', description: 'The arguments as JSON text.' },
                result: { type: 'string', const: '' },
              },
            },
          ],
        },
      },
    },
    node: (task, { entries = [] }) => ({
      description: task,
      servers: entries.flatMap(entry => entry.kind === 'toolCall' && entry.serverName ? [{ name: entry.serverName, tools: [entry.toolName] }] : []),
    }),
  },
  signal: {
    about: 'Starts every automation that waits for this step. The task says in a few words what for.',
    settings: { topic: { type: 'string', description: 'The name the automations wait for.' } },
    node: task => ({ description: task }),
  },
};

export const stepKindOf = (value: unknown): StepKind | undefined => STEP_KINDS.find(kind => kind === value);

export const STEP_KIND_SCHEMA = {
  type: 'string',
  enum: STEP_KINDS,
  description: STEP_KINDS.map(kind => `${kind}: ${STEPS_TO_BUILD[kind].about}`).join(' '),
};

export const STEP_SETTINGS_SCHEMA = {
  type: 'object',
  description: `What a kind of step can be set to. ${STEP_KINDS.map(kind => `${kind}: ${Object.keys(STEPS_TO_BUILD[kind].settings).join(', ')}.`).join(' ')}`,
  additionalProperties: false,
  properties: Object.assign({}, ...STEP_KINDS.map(kind => STEPS_TO_BUILD[kind].settings)),
};

/** What of the given settings this kind of step has. */
export function settingsFor(kind: StepKind, given: unknown): Settings {
  return given && typeof given === 'object' ? pick(given, Object.keys(STEPS_TO_BUILD[kind].settings)) as Settings : {};
}

export function nodeToBuild(kind: StepKind, task: string, settings: Settings): Settings & { type: StepKind } {
  return { type: kind, ...STEPS_TO_BUILD[kind].node(task, settings), ...settings };
}
