/**
 * Pure (de)serialization + validation helpers for the FLUJO package manifest
 * format (issue #192). No I/O, no crypto, no Node/browser-only APIs — these run
 * in the wizard, the registry backstop, and the installer alike.
 */
import type { Model } from '../model/model';
import type { Flow } from '../flow/flow';
import {
  isPersonaControlledPlannedExecution,
  type PlannedExecution,
} from '../plannedExecution/plannedExecution';
import { appsNamedInAgent } from '@/utils/shared/appNamesInAgent';
import { stepModelIds } from '@/utils/shared/flowModelBoundary';
import { subflowStepTargets } from '@/utils/shared/whereUsed';
import { AGENT_IN_FILE, AUTOMATION_IN_FILE, MODEL_IN_FILE, settingsAt, type PackagedModelExtras } from './fileFields';
import { collectSecretPlaceholdersDeep } from './secrets';
import type { PackageSecret } from './secrets';
import type {
  FlujoPackage,
  PackageApiKeyRef,
  PackagedBehaviorTemplate,
  PackagedFlow,
  PackagedFlowReferences,
  PackagedMcpServer,
  PackagedModel,
  PackagedPersonaTemplate,
  PackagedPlannedExecution,
  PackagedRoleTemplate,
  PackagedTrigger,
  PackageGlobal,
} from './package';
import { flujoPackageSchema } from './package.schema';

const referencesOf = (flowIds: Iterable<string>, modelIds: Iterable<string>, apps: Iterable<string>): PackagedFlowReferences => {
  const found = { flowIds: [...new Set(flowIds)], modelIds: [...new Set(modelIds)], mcpServerNames: [...new Set(apps)] };
  return Object.fromEntries(Object.entries(found).filter(([, all]) => all.length > 0));
};

/** The helpers, AI models and apps an agent needs, wherever its steps name them. */
export function collectFlowReferences(flow: Flow): PackagedFlowReferences {
  const nodes = flow.nodes ?? [];
  return referencesOf(
    nodes.flatMap(subflowStepTargets),
    nodes.flatMap(({ type, data }) => stepModelIds(data?.type ?? type, data?.properties)),
    appsNamedInAgent({ ...flow, nodes }),
  );
}

/** What an automation needs: its agent or AI with the apps they get, whoever checks its condition, and the agent or app that starts it. */
export function collectAutomationReferences({ flowId, modelId, given, aiGate, trigger }: Pick<PlannedExecution, 'flowId' | 'modelId' | 'given' | 'aiGate'> & { trigger: PackagedTrigger }): PackagedFlowReferences {
  const checks = [aiGate, trigger.type === 'mcp-poll' ? trigger.evaluate : undefined];
  return referencesOf(
    [flowId, ...checks.map((check) => check?.mode === 'flow-gate' ? check.flowId : undefined), trigger.type === 'flow-event' ? trigger.source.flowId : undefined].filter((id): id is string => Boolean(id)),
    [...(modelId ? [modelId] : []), ...checks.flatMap((check) => check?.mode === 'llm-gate' ? [check.modelId] : [])],
    [...('serverName' in trigger ? [trigger.serverName] : []), ...(given?.apps ?? []).map(({ server }) => server)],
  );
}

/** Model input for {@link serializePackage}: the source model + how its key is bound. */
export interface PackageModelInput {
  model: Model;
  apiKeyRef?: PackageApiKeyRef;
}

/** Inputs the serializer assembles into a validated {@link FlujoPackage}. */
export interface SerializePackageInput {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  publisher?: string;
  tags?: string[];
  requiredGlobals?: string[];
  globals?: PackageGlobal[];
  secrets?: PackageSecret[];
  models?: PackageModelInput[];
  /** Already declared by-reference (env/header values never present). */
  mcpServers?: PackagedMcpServer[];
  flows?: Flow[];
  plannedExecutions?: PlannedExecution[];
  roleTemplates?: PackagedRoleTemplate[];
  behaviorTemplates?: PackagedBehaviorTemplate[];
  personaTemplates?: PackagedPersonaTemplate[];
}

/** An AI of another computer or an outside agent answers only there; its address says nothing to anybody else. */
export const answersOnlyThere = ({ provider }: { provider?: string }): boolean => provider === 'fleet' || provider === 'a2a';

function packModel({ model, apiKeyRef }: PackageModelInput): PackagedModel {
  const { baseUrl, ...settings } = settingsAt(model, MODEL_IN_FILE, 'inside');
  return {
    ...settings,
    ...(baseUrl !== undefined && !answersOnlyThere(model) ? { baseUrl } : {}),
    apiKeyRef: apiKeyRef ?? { kind: 'none' },
  };
}

/** Settings beside the models, without the AIs in them that are not in the file. */
function packModelExtras(models: Model[]): Record<string, PackagedModelExtras> | undefined {
  const isInFile = (id: string) => models.some((model) => model.id === id);
  const extras = models.flatMap((model): Array<[string, PackagedModelExtras]> => {
    const { standInId, fallbackPolicy, ...others } = settingsAt(model, MODEL_IN_FILE, 'beside');
    const beside: PackagedModelExtras = {
      ...others,
      ...(standInId && isInFile(standInId) ? { standInId } : {}),
      ...(fallbackPolicy ? { fallbackPolicy: { ...fallbackPolicy, modelIds: fallbackPolicy.modelIds.filter(isInFile) } } : {}),
    };
    return Object.keys(beside).length > 0 ? [[model.id, beside]] : [];
  });
  return extras.length > 0 ? Object.fromEntries(extras) : undefined;
}

/** Deep JSON clone (data-only structures). */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Strip the webhook token (and any per-instance secret state) from a planned execution. */
function packPlannedExecution(pe: PlannedExecution): PackagedPlannedExecution {
  if (isPersonaControlledPlannedExecution(pe)) {
    throw new Error('Persona-targeted planned executions cannot be packaged.');
  }
  const copy = clone(settingsAt(pe, AUTOMATION_IN_FILE, 'inside'));
  if (copy.trigger && copy.trigger.type === 'webhook') {
    // Remove the shared secret entirely — never packaged.
    delete (copy.trigger as { token?: string }).token;
  }
  if (copy.trigger && copy.trigger.type === 'mcp-event') {
    delete (copy.trigger as { secret?: string }).secret;
    // A conversation id only means something on this installation.
    delete copy.trigger.steerConversationId;
  }
  return copy;
}

/** Assemble a (not-yet-validated) FlujoPackage from raw inputs. */
function buildPackage(input: SerializePackageInput): FlujoPackage {
  const models = input.models ?? [];
  const agentIds = new Set((input.flows ?? []).map(({ id }) => id));
  return {
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    description: input.description,
    version: input.version,
    author: input.author,
    publisher: input.publisher,
    tags: input.tags,
    requiredGlobals: input.requiredGlobals,
    globals: input.globals,
    secrets: input.secrets ?? [],
    models: models.map(packModel),
    modelExtras: packModelExtras(models.map(({ model }) => model)),
    mcpServers: input.mcpServers ?? [],
    flows: (input.flows ?? []).map<PackagedFlow>((flow) => {
      const { flowIds = [], ...others } = collectFlowReferences(flow);
      const helpers = flowIds.filter((id) => agentIds.has(id));
      const references = { ...others, ...(helpers.length > 0 ? { flowIds: helpers } : {}) };
      const agent = settingsAt(flow, AGENT_IN_FILE, 'inside');
      return Object.keys(references).length ? { flow: agent, references } : { flow: agent };
    }),
    plannedExecutions: (input.plannedExecutions ?? []).map(packPlannedExecution),
    roleTemplates: input.roleTemplates ? clone(input.roleTemplates) : undefined,
    behaviorTemplates: input.behaviorTemplates ? clone(input.behaviorTemplates) : undefined,
    personaTemplates: input.personaTemplates ? clone(input.personaTemplates) : undefined,
  };
}

/**
 * Build, sanitize, validate, and serialize a package to canonical JSON.
 * Strips model `ApiKey`s and webhook tokens, refuses `encrypted:` blobs,
 * and validates against the shared schema.
 */
export function serializePackage(input: SerializePackageInput): {
  json: string;
  package: FlujoPackage;
} {
  const draft = buildPackage(input);
  const validated: FlujoPackage = flujoPackageSchema.parse(draft);
  const json = JSON.stringify(validated);
  return { json, package: validated };
}

/**
 * Parse + validate a package JSON string. Throws (via Zod) on any schema violation.
 */
export function parsePackage(json: string): FlujoPackage {
  const raw = JSON.parse(json);
  return flujoPackageSchema.parse(raw);
}

/** Result of {@link validatePackage}: never throws. */
export interface ValidatePackageResult {
  success: boolean;
  data?: FlujoPackage;
  errors?: string[];
  /** Non-fatal advisories (e.g. a declared-but-unused secret). */
  warnings?: string[];
}

/** Declared secrets that nothing in the package references. */
function unusedSecretWarnings(pkg: FlujoPackage): string[] {
  const referenced = new Set<string>(collectSecretPlaceholdersDeep(pkg));
  for (const model of pkg.models) {
    if (model.apiKeyRef.kind === 'secret') referenced.add(model.apiKeyRef.secret);
  }
  for (const server of pkg.mcpServers) {
    for (const decl of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
      if (decl.secretRef) referenced.add(decl.secretRef);
    }
  }
  return pkg.secrets
    .filter((s) => !referenced.has(s.name))
    .map((s) => `secret "${s.name}" is declared but never referenced`);
}

/**
 * Non-throwing validation for the registry backstop and wizard live-validation.
 * Returns typed data + advisory warnings on success, or human-readable errors.
 */
export function validatePackage(value: unknown): ValidatePackageResult {
  const result = flujoPackageSchema.safeParse(value);
  if (!result.success) {
    const errors = result.error.issues.map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    return { success: false, errors };
  }
  const data: FlujoPackage = result.data;
  return { success: true, data, warnings: unusedSecretWarnings(data) };
}
