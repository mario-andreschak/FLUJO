/**
 * Guided flow-authoring contract (issue #338).
 *
 * SimpleFlowSpec is deliberately small enough for a compact model or a human
 * form to author reliably. It is not a second runtime format: the pure lowerer
 * expands it into the existing FlowSpec and the normal compiler remains the
 * single source of truth for ReactFlow output.
 */
import type { EdgeCondition, EdgeConditionKind } from './edgeConditions';
import {
  HUMAN_FIELD_TYPES,
  HUMAN_ROUTES,
  HUMAN_STEP_MODES,
  MAX_HUMAN_FIELDS,
  MAX_HUMAN_OPTIONS,
  MAX_HUMAN_TEXT_CHARS,
  MAX_HUMAN_TIMEOUT_MINUTES,
  MIN_HUMAN_TIMEOUT_MINUTES,
  type HumanRoute,
  type HumanStepProperties,
} from './humanStep';
import {
  compileFlowSpec,
  humanStepFields,
  type CompileContext,
  type CompileIssue,
  type CompileOptions,
  type CompileResult,
  type FlowSpec,
  type FlowSpecEdge,
  type FlowSpecNode,
  type FlowSpecServerRef,
} from './flowSpecCompiler';
import { toolMeant } from './toolMeant';

export const SIMPLE_FLOW_SPEC_VERSION = 1 as const;

/**
 * A Human step in a guided flow (#1095). Approve or submit goes on, anything else stops the
 * run unless a route with that `humanOutcome` leads on.
 */
export type SimpleHumanStep = Pick<HumanStepProperties, 'title' | 'review' | 'fields' | 'outputVariable'
  | 'timeoutMinutes' | 'rejectedText' | 'timedOutText'> & Required<Pick<HumanStepProperties, 'mode' | 'prompt'>>;

export interface SimpleFlowStep {
  /** Stable local identifier used by optional routes. */
  id: string;
  /** Plain-language instruction for this step. A Human step may leave it out. */
  task?: string;
  /** Makes this step wait for a person instead of running a model. */
  human?: SimpleHumanStep;
  /** Human-facing label. Defaults to a title derived from id. */
  label?: string;
  /** Optional per-step model override. Defaults to the top-level model. */
  model?: string;
  /** Tools as `app/tool`; `app` alone enables all its tools. Other spellings an AI knows are understood too, see `toolMeant`. */
  tools?: string[];
  /** Existing flow id/name. When present this is a subflow step, not a model step. */
  flow?: string;
}

export interface SimpleFlowRoute {
  from: string;
  to: string;
  /** Optional deterministic condition. Omit for the fallback route. */
  when?: Pick<EdgeCondition, 'value' | 'ignoreCase' | 'negate'> & { kind: Exclude<EdgeConditionKind, 'exists' | 'gt' | 'gte' | 'lt' | 'lte'> };
  /** Only from a Human step: the answer this route is for. Without it the route is the way after an OK. */
  humanOutcome?: HumanRoute;
}

export interface SimpleFlowSpec {
  profile?: 'simple';
  version?: typeof SIMPLE_FLOW_SPEC_VERSION;
  name: string;
  goal: string;
  /** Default model for agent steps. Individual steps may override it. */
  model?: string;
  steps: SimpleFlowStep[];
  /**
   * Omit for a linear flow in step order. When supplied, routes describe the
   * step-to-step graph; entry and terminal edges are inferred.
   */
  routes?: SimpleFlowRoute[];
}

const RUN_VAR_PATTERN = '^[A-Za-z_][A-Za-z0-9_-]*$';

/**
 * JSON Schema used by MCP tools and model structured-output adapters. Keeping
 * it next to the TypeScript contract prevents giant prose descriptions from
 * becoming the effective schema.
 */
export const SIMPLE_FLOW_SPEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'goal', 'steps'],
  properties: {
    profile: { type: 'string', const: 'simple' },
    version: { type: 'integer', const: SIMPLE_FLOW_SPEC_VERSION },
    name: { type: 'string', minLength: 1 },
    goal: { type: 'string', minLength: 1 },
    model: { type: 'string', minLength: 1 },
    steps: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        anyOf: [{ required: ['task'] }, { required: ['human'] }],
        properties: {
          id: { type: 'string', minLength: 1, pattern: '^[A-Za-z][A-Za-z0-9_-]*$' },
          task: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          model: { type: 'string', minLength: 1 },
          tools: {
            type: 'array',
            uniqueItems: true,
            items: { type: 'string', minLength: 1 },
          },
          flow: { type: 'string', minLength: 1 },
          human: {
            type: 'object',
            additionalProperties: false,
            required: ['mode', 'prompt'],
            properties: {
              mode: { type: 'string', enum: HUMAN_STEP_MODES },
              prompt: { type: 'string', minLength: 1 },
              title: { type: 'string', minLength: 1 },
              review: {
                type: 'object',
                additionalProperties: false,
                required: ['source'],
                properties: {
                  source: { type: 'string', enum: ['last-assistant', 'variable'] },
                  variable: { type: 'string', pattern: RUN_VAR_PATTERN },
                  format: { type: 'string', enum: ['text', 'json'] },
                },
              },
              fields: {
                type: 'array',
                minItems: 1,
                maxItems: MAX_HUMAN_FIELDS,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['name', 'type'],
                  properties: {
                    name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_-]{0,63}$' },
                    label: { type: 'string', minLength: 1 },
                    type: { type: 'string', enum: HUMAN_FIELD_TYPES },
                    required: { type: 'boolean' },
                    options: {
                      type: 'array',
                      minItems: 1,
                      maxItems: MAX_HUMAN_OPTIONS,
                      uniqueItems: true,
                      items: { type: 'string', minLength: 1 },
                    },
                    min: { type: 'number' },
                    max: { type: 'number' },
                    maxLength: { type: 'integer', minimum: 1, maximum: MAX_HUMAN_TEXT_CHARS },
                  },
                },
              },
              outputVariable: { type: 'string', pattern: RUN_VAR_PATTERN },
              timeoutMinutes: { type: 'number', minimum: MIN_HUMAN_TIMEOUT_MINUTES, maximum: MAX_HUMAN_TIMEOUT_MINUTES },
              rejectedText: { type: 'string' },
              timedOutText: { type: 'string' },
            },
          },
        },
      },
    },
    routes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['from', 'to'],
        properties: {
          from: { type: 'string', minLength: 1 },
          to: { type: 'string', minLength: 1 },
          when: {
            type: 'object',
            additionalProperties: false,
            required: ['kind'],
            properties: {
              kind: { type: 'string', enum: ['contains', 'equals', 'regex', 'always'] },
              value: { type: 'string' },
              ignoreCase: { type: 'boolean' },
              negate: { type: 'boolean' },
            },
          },
          humanOutcome: { type: 'string', enum: HUMAN_ROUTES },
        },
      },
    },
  },
} as const;

export interface LowerSimpleFlowResult {
  spec: FlowSpec;
  issues: CompileIssue[];
}

export interface CompileSimpleFlowResult extends CompileResult {
  /** Expanded advanced spec, useful for previews and repair feedback. */
  loweredSpec: FlowSpec;
}

function titleFromId(id: string): string {
  const text = id.replace(/[_-]+/g, ' ').trim();
  return text ? text.replace(/\b\w/g, (char) => char.toUpperCase()) : 'Step';
}

function serversFromTools(tools: string[] | undefined, nodeKey: string, issues: CompileIssue[], context: CompileContext): FlowSpecServerRef[] {
  const servers = (context.servers ?? []).map(({ name }) => name);
  const grouped = new Map<string, Set<string>>();
  for (const raw of tools ?? []) {
    const ref = typeof raw === 'string' ? raw.trim() : '';
    if (!ref) continue;
    const [first, ...rest] = ref.split('/');
    const { server, tool } = toolMeant(ref, servers, context.serverTools) ?? { server: first.trim(), tool: rest.join('/').trim() };
    if (!server) {
      issues.push({
        severity: 'warning',
        code: 'simple-tool-invalid',
        nodeKey,
        message: `Step "${nodeKey}": ignored tool reference "${ref}"; use server/tool.`,
      });
      continue;
    }
    if (!grouped.has(server)) grouped.set(server, new Set());
    if (tool) grouped.get(server)!.add(tool);
  }
  return [...grouped].map(([name, names]) => ({
    name,
    ...(names.size > 0 ? { tools: [...names] } : {}),
  }));
}

/**
 * Deterministically expand a guided specification into the full FlowSpec.
 * Invalid references are reported and skipped; the normal compiler then
 * performs model/server/flow resolution and structural validation.
 */
export function lowerSimpleFlowSpec(simple: SimpleFlowSpec, context: CompileContext = {}): LowerSimpleFlowResult {
  const issues: CompileIssue[] = [];
  const inputSteps = Array.isArray(simple?.steps) ? simple.steps : [];
  const seen = new Set<string>();
  const steps: SimpleFlowStep[] = [];

  for (const candidate of inputSteps) {
    const id = typeof candidate?.id === 'string' ? candidate.id.trim() : '';
    const task = typeof candidate?.task === 'string' ? candidate.task.trim() : '';
    const human: unknown = candidate?.human;
    if (!id || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) {
      issues.push({
        severity: 'error',
        code: 'simple-step-id-invalid',
        message: 'Every simple step needs an id matching ^[A-Za-z][A-Za-z0-9_-]*$.',
      });
      continue;
    }
    if (seen.has(id)) {
      issues.push({
        severity: 'error',
        code: 'simple-step-id-duplicate',
        nodeKey: id,
        message: `Duplicate simple step id "${id}"; the later step was dropped.`,
      });
      continue;
    }
    if (human !== undefined && (!human || typeof human !== 'object' || Array.isArray(human))) {
      issues.push({
        severity: 'error',
        code: 'simple-human-invalid',
        nodeKey: id,
        message: `Step "${id}": "human" must be an object with a mode and a prompt.`,
      });
      continue;
    }
    if (!task && !human) {
      issues.push({
        severity: 'error',
        code: 'simple-step-task-missing',
        nodeKey: id,
        message: `Step "${id}" needs a non-empty task, or a human part that asks a person.`,
      });
      continue;
    }
    if (human && (candidate.flow !== undefined || candidate.model !== undefined || candidate.tools !== undefined)) {
      issues.push({
        severity: 'warning',
        code: 'simple-human-extra',
        nodeKey: id,
        message: `Step "${id}" waits for a person, so its flow, model and tools are ignored.`,
      });
    }
    seen.add(id);
    steps.push({ ...candidate, id, task });
  }

  const startKey = '__start';
  const finishKey = '__finish';
  const nodes: FlowSpecNode[] = [{
    key: startKey,
    type: 'start',
    label: 'Start',
  }];

  for (const step of steps) {
    const label = typeof step.label === 'string' && step.label.trim()
      ? step.label.trim()
      : titleFromId(step.id);
    if (step.human) {
      nodes.push({
        key: step.id,
        type: 'human',
        label,
        ...(step.task ? { description: step.task } : {}),
        ...humanStepFields(step.human, ['onReject', 'onTimeout']),
      });
      continue;
    }
    const task = step.task ?? '';
    const flow = typeof step.flow === 'string' ? step.flow.trim() : '';
    if (flow) {
      nodes.push({
        key: step.id,
        type: 'subflow',
        label,
        description: task,
        flow,
        prompt: task,
        inputMode: 'full-history',
        outputMode: 'final-only',
      });
      continue;
    }
    const model = typeof step.model === 'string' && step.model.trim()
      ? step.model.trim()
      : typeof simple?.model === 'string'
        ? simple.model.trim()
        : '';
    nodes.push({
      key: step.id,
      type: 'process',
      label,
      description: task,
      prompt: task,
      ...(model ? { model } : {}),
      servers: serversFromTools(step.tools, step.id, issues, context),
      inputMode: 'full-history',
      outputMode: 'latest-message',
    });
  }
  nodes.push({ key: finishKey, type: 'finish', label: 'Finish' });

  const edges: FlowSpecEdge[] = [];
  const routes = Array.isArray(simple?.routes) ? simple.routes : [];
  if (routes.length === 0) {
    const chain = [startKey, ...steps.map((step) => step.id), finishKey];
    for (let index = 0; index < chain.length - 1; index++) {
      edges.push({ from: chain[index], to: chain[index + 1] });
    }
  } else {
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const route of routes) {
      const from = typeof route?.from === 'string' ? route.from.trim() : '';
      const to = typeof route?.to === 'string' ? route.to.trim() : '';
      if (!seen.has(from) || !seen.has(to)) {
        issues.push({
          severity: 'error',
          code: 'simple-route-unresolved',
          nodeKey: from || undefined,
          message: `Simple route "${from}" → "${to}" references an unknown step.`,
        });
        continue;
      }
      edges.push({ from, to, ...(route.when ? { condition: route.when as EdgeCondition } : {}), ...(route.humanOutcome ? { humanOutcome: route.humanOutcome } : {}) });
      if (!route.humanOutcome || route.humanOutcome === 'accepted') outgoing.add(from);
      incoming.add(to);
    }
    const leadsBackToEach = steps.every((step) => incoming.has(step.id));
    for (const [index, step] of steps.entries()) {
      if (leadsBackToEach ? index === 0 : !incoming.has(step.id)) edges.push({ from: startKey, to: step.id });
      if (!outgoing.has(step.id)) edges.push({ from: step.id, to: finishKey });
    }
  }

  return {
    spec: {
      name: typeof simple?.name === 'string' ? simple.name.trim() : '',
      description: typeof simple?.goal === 'string' ? simple.goal.trim() : '',
      nodes,
      edges,
    },
    issues,
  };
}

/** Lower and compile through the existing advanced compiler. */
export function compileSimpleFlowSpec(
  simple: SimpleFlowSpec,
  context: CompileContext = {},
  options: CompileOptions = {},
): CompileSimpleFlowResult {
  const lowered = lowerSimpleFlowSpec(simple, context);
  // A SimpleFlowSpec always describes a newly authored flow. Preserve an
  // explicit caller override, but otherwise use the current Subflow defaults.
  const compiled = compileFlowSpec(lowered.spec, context, {
    newSubflowDefaults: true,
    ...options,
  });
  const issues = [...lowered.issues, ...compiled.issues];
  return {
    ...compiled,
    loweredSpec: lowered.spec,
    issues,
    errorCount: issues.filter((issue) => issue.severity === 'error').length,
    warningCount: issues.filter((issue) => issue.severity === 'warning').length,
  };
}
