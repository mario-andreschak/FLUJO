/**
 * Zod validation schema for the FLUJO package manifest format (issue #192).
 *
 * `flujoPackageSchema` is the single source of truth for validation: the same
 * schema runs in the authoring wizard, as the registry API's server-side
 * backstop, and at install time. It mirrors the TS types in `package.ts` and is
 * intentionally looser on the deeply-nested ReactFlow flow JSON (passthrough),
 * matching the older `../packages/manifest.ts` pattern.
 *
 * Hard security backstops enforced here:
 *  - model / MCP-server objects are `.strict()` — a stray `ApiKey`, `command`,
 *    `rootPath`, `serverUrl`, or OAuth field is REJECTED, not silently stripped;
 *  - no string anywhere may begin with the `encrypted:` prefix;
 *  - every `{{secret.NAME}}` placeholder and explicit secret ref must resolve to
 *    a declared `secrets[]` entry;
 *  - every package-internal flow reference (subflow / planned-execution
 *    `flowId`) must resolve to a packaged flow.
 */
import has from 'lodash/has';
import { z } from 'zod';
import {
  ENCRYPTED_PREFIX,
  IDENTIFIER_REGEX,
  PACKAGE_SCHEMA_VERSION,
  SEMVER_REGEX,
} from './constants';
import {
  PersonaPresentationSchema,
  RoleBehaviorSlotSchema,
  RoleDefinitionSchema,
  RoleVersionSchema,
} from '../enduringAgent/schemas';
import {
  PERSONA_AUTONOMY_LEVELS,
  PERSONA_INTERRUPTION_POLICIES,
} from '../enduringAgent/enduringAgent';
import { collectSecretPlaceholdersDeep, listSecretPlaceholders } from './secrets';

export const PUBLIC_IDENTITY_MESSAGE = 'Package identities and public labels cannot contain secret placeholders';
const publicPackageString = z.string().refine(
  value => listSecretPlaceholders(value).length === 0,
  PUBLIC_IDENTITY_MESSAGE,
);

/** Deep-scan a value for any string beginning with the `encrypted:` prefix. */
export function hasEncryptedBlob(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith(ENCRYPTED_PREFIX);
  if (Array.isArray(value)) return value.some(hasEncryptedBlob);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasEncryptedBlob);
  }
  return false;
}

export const packageSecretSchema = z
  .object({
    name: z.string().min(1).regex(IDENTIFIER_REGEX, 'invalid secret name'),
    description: z.string().optional(),
    required: z.boolean(),
    default: z.string().optional(),
  })
  .strict();

export const packageGlobalSchema = z
  .object({
    name: z.string().min(1).regex(IDENTIFIER_REGEX, 'invalid global variable name'),
    description: z.string().optional(),
    required: z.boolean(),
    isSecret: z.boolean().optional(),
  })
  .strict();

export const packageApiKeyRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('secret'), secret: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('global'), var: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);

export const packagedModelSchema = z
  .object({
    id: publicPackageString.min(1),
    name: publicPackageString.min(1),
    displayName: publicPackageString.optional(),
    description: z.string().optional(),
    baseUrl: z.string().optional(),
    provider: z.string().optional(),
    adapter: z.string().optional(),
    promptTemplate: z.string().optional(),
    reasoningSchema: z.string().optional(),
    temperature: z.string().optional(),
    reasoningEffort: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,31}$/).optional(),
    reasoningEffortOptions: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,31}$/)).max(32).optional(),
    reasoningEffortWire: z.enum(['reasoning_effort', 'chat_template_kwargs', 'both']).optional(),
    thinkingLevel: z.enum(['minimal', 'low', 'medium', 'high']).optional(),
    thinkingBudget: z.number().int().min(-1).optional(),
    serviceTier: z.enum(['default', 'priority']).optional(),
    functionCallingSchema: z.string().optional(),
    contextWindow: z.number().optional(),
    supportsTools: z.boolean().optional(),
    supportedParameters: z.array(z.string()).optional(),
    inputModalities: z.array(z.string()).optional(),
    outputModalities: z.array(z.string()).optional(),
    visionInputCapability: z.enum(['supported', 'unsupported', 'unknown']).optional(),
    maxTurns: z.number().optional(),
    maxTokens: z.number().optional(),
    compactionThreshold: z.number().optional(),
    compactionThresholdPercent: z.number().min(1).max(100).optional(),
    folder: z.string().optional(),
    favorite: z.boolean().optional(),
    apiKeyRef: packageApiKeyRefSchema,
  })
  // strict: reject a leaked `ApiKey` (or any encrypted key material) outright.
  .strict();

/** Settings of AI models that came after version 1 of the file. A FLUJO that does not know this part passes over it. */
export const packagedModelExtrasSchema = z
  .object({
    azureApiVersion: z.string().optional(),
    passedOnTo: z.string().optional(),
    standInId: publicPackageString.min(1).optional(),
    fallbackPolicy: z
      .object({
        modelIds: z.array(publicPackageString.min(1)),
        triggers: z.array(z.enum(['rate_limit', 'unavailable', 'timeout'])).optional(),
        cooldownSeconds: z.number().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const mcpInstallOriginSchema = z
  .object({
    sourceType: z.enum(['github', 'registry', 'marketplace', 'remote']),
    ref: z.string().optional(),
    gitRef: z.string().min(1).optional(),
    subdirectory: z.string().min(1).optional(),
    installCommand: z.string().min(1).max(4096).optional(),
    buildCommand: z.string().min(1).max(4096).optional(),
    url: z.string().optional(),
    name: publicPackageString.optional(),
  })
  .strict()
  .superRefine((origin, ctx) => {
    if (origin.sourceType === 'remote' && !origin.url) {
      ctx.addIssue({ code: 'custom', message: "installOrigin 'remote' requires a url" });
    }
    if (
      (origin.sourceType === 'github' || origin.sourceType === 'registry') &&
      !origin.ref
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `installOrigin '${origin.sourceType}' requires a ref`,
      });
    }
  });

export const envDeclarationSchema = z
  .object({
    name: publicPackageString.min(1),
    isSecret: z.boolean(),
    secretRef: z.string().optional(),
    globalVar: z.string().optional(),
    globalTemplate: z.string().optional(),
  })
  .strict()
  .superRefine((declaration, ctx) => {
    if (
      declaration.globalTemplate !== undefined &&
      !/\$\{global:[A-Za-z0-9_.-]+\}/.test(declaration.globalTemplate)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['globalTemplate'],
        message: 'globalTemplate must contain at least one ${global:NAME} reference',
      });
    }
  });

export const mcpArgTemplateSchema = z
  .object({
    index: z.number().int().nonnegative(),
    value: z.string().min(1),
  })
  .strict()
  .superRefine((template, ctx) => {
    if (!/\$\{global:[A-Za-z0-9_.-]+\}/.test(template.value)) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'argument template must contain at least one ${global:NAME} reference',
      });
    }
  });

export const packagedMcpServerSchema = z
  .object({
    name: publicPackageString.min(1),
    transport: z.enum(['stdio', 'sse', 'streamable', 'websocket']),
    disabled: z.boolean().optional(),
    folder: z.string().optional(),
    installOrigin: mcpInstallOriginSchema,
    envDeclarations: z.array(envDeclarationSchema),
    headerDeclarations: z.array(envDeclarationSchema).optional(),
    argTemplates: z.array(mcpArgTemplateSchema).optional(),
  })
  // strict: reject raw `command`/`args`/`rootPath`/`serverUrl`/OAuth/server files.
  .strict();

export const packagedFlowSchema = z.object({
  flow: z
    .object({
      id: publicPackageString.min(1),
      name: publicPackageString.min(1),
      nodes: z.array(z.any()),
      edges: z.array(z.any()),
    })
    .catchall(z.unknown())
    .superRefine((flow, ctx) => {
      const record = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? value as Record<string, unknown> : undefined;
      const check = (value: unknown, path: Array<string | number>) => {
        if (listSecretPlaceholders(value).length > 0) {
          ctx.addIssue({ code: 'custom', path, message: PUBLIC_IDENTITY_MESSAGE });
        }
      };
      flow.nodes.forEach((value, index) => {
        const node = record(value);
        check(node?.id, ['nodes', index, 'id']);
        const data = record(node?.data);
        check(data?.label, ['nodes', index, 'data', 'label']);
        const props = record(data?.properties);
        for (const field of ['flowId', 'subflowId', 'subFlowId', 'boundModel', 'modelId', 'model',
          'boundServer', 'mcpServer', 'serverName', 'server', 'modelName']) {
          check(props?.[field], ['nodes', index, 'data', 'properties', field]);
        }
        if (Array.isArray(props?.parallelSubflowIds)) {
          props.parallelSubflowIds.forEach((id, item) =>
            check(id, ['nodes', index, 'data', 'properties', 'parallelSubflowIds', item]));
        }
      });
      flow.edges.forEach((value, index) => {
        const edge = record(value);
        for (const field of ['id', 'source', 'target', 'sourceHandle', 'targetHandle']) {
          check(edge?.[field], ['edges', index, field]);
        }
      });
    }),
  references: z
    .object({
      flowIds: z.array(publicPackageString).optional(),
      modelIds: z.array(publicPackageString).optional(),
      mcpServerNames: z.array(publicPackageString).optional(),
    })
    .optional(),
});

export const packagedBehaviorTemplateSchema = RoleBehaviorSlotSchema.extend({
  id: z.string().min(1).max(256),
}).strict();

export const packagedRoleTemplateSchema = z.object({
  definition: RoleDefinitionSchema,
  versions: z.array(RoleVersionSchema).min(1),
}).strict();

export const packagedPersonaTemplateSchema = z.object({
  name: z.string().trim().min(1),
  roleVersionId: z.string().min(1),
  mission: z.string().trim().optional(),
  presentation: PersonaPresentationSchema.optional(),
  autonomyLevel: z.enum(PERSONA_AUTONOMY_LEVELS),
  interruptionPolicy: z.enum(PERSONA_INTERRUPTION_POLICIES),
}).strict();

export const packagedPlannedExecutionSchema = z
  .object({
    id: publicPackageString.min(1),
    name: publicPackageString.min(1),
    enabled: z.boolean(),
    /** Package-internal flow reference, remapped at install. Empty when an AI does the work. */
    flowId: publicPackageString,
    /** Package-internal model reference, remapped at install. */
    modelId: publicPackageString.min(1).optional(),
    prompt: z.string(),
    trigger: z.any(),
  })
  .catchall(z.unknown())
  .superRefine((execution, ctx) => {
    // Persona identities and Behavior bindings are workspace-local trusted
    // control-plane targets. A portable package may describe only a legacy
    // Flow execution; accepting any of these fields would let registry content target
    // an existing Persona when installed into an unrelated workspace.
    for (const field of [
      'personaId',
      'behaviorSlotKey',
      'personaRetired',
      'personaArchived',
      'trigger.source.personaId',
    ]) {
      if (has(execution, field)) {
        ctx.addIssue({
          code: 'custom',
          path: field.split('.'),
          message: `${field} is not supported in packaged planned executions`,
        });
      }
    }
  });

export const flujoPackageSchema = z
  .object({
    schemaVersion: z.literal(PACKAGE_SCHEMA_VERSION),
    id: publicPackageString.min(1),
    name: publicPackageString.min(1),
    description: z.string().optional(),
    version: z.string().regex(SEMVER_REGEX, 'version must be valid semver'),
    author: z.string().optional(),
    publisher: z.string().optional(),
    tags: z.array(z.string()).optional(),
    requiredGlobals: z.array(z.string()).optional(),
    globals: z.array(packageGlobalSchema).optional(),
    secrets: z.array(packageSecretSchema),
    models: z.array(packagedModelSchema),
    modelExtras: z.record(z.string(), packagedModelExtrasSchema).optional(),
    mcpServers: z.array(packagedMcpServerSchema),
    flows: z.array(packagedFlowSchema),
    plannedExecutions: z.array(packagedPlannedExecutionSchema),
    roleTemplates: z.array(packagedRoleTemplateSchema).optional(),
    behaviorTemplates: z.array(packagedBehaviorTemplateSchema).optional(),
    personaTemplates: z.array(packagedPersonaTemplateSchema).optional(),
  })
  .superRefine((pkg, ctx) => {
    // Backstop: no encrypted ciphertext may ride along anywhere.
    if (hasEncryptedBlob(pkg)) {
      ctx.addIssue({
        code: 'custom',
        message: `package contains an '${ENCRYPTED_PREFIX}' value; secret material must never be serialized`,
      });
    }

    // Every referenced secret name must be declared.
    const declared = new Set(pkg.secrets.map((s) => s.name));
    const referenced = new Set<string>(collectSecretPlaceholdersDeep(pkg));
    for (const model of pkg.models) {
      if (model.apiKeyRef.kind === 'secret') referenced.add(model.apiKeyRef.secret);
    }
    for (const server of pkg.mcpServers) {
      for (const decl of [...server.envDeclarations, ...(server.headerDeclarations ?? [])]) {
        if (decl.secretRef) referenced.add(decl.secretRef);
      }
    }
    for (const name of referenced) {
      if (!declared.has(name)) {
        ctx.addIssue({
          code: 'custom',
          message: `secret "${name}" is referenced but not declared in secrets[]`,
        });
      }
    }

    // Role/Behavior templates are immutable configuration. Their references
    // must remain package-local so importing never silently targets an unrelated
    // workspace Role with a coincidentally matching id.
    const roleDefinitionIds = new Set<string>();
    const roleVersionIds = new Set<string>();
    const roleCoordinates = new Set<string>();
    for (const [templateIndex, template] of (pkg.roleTemplates ?? []).entries()) {
      if (roleDefinitionIds.has(template.definition.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['roleTemplates', templateIndex, 'definition', 'id'],
          message: `duplicate Role definition id "${template.definition.id}"`,
        });
      }
      roleDefinitionIds.add(template.definition.id);
      for (const [versionIndex, version] of template.versions.entries()) {
        if (version.roleDefinitionId !== template.definition.id) {
          ctx.addIssue({
            code: 'custom',
            path: ['roleTemplates', templateIndex, 'versions', versionIndex, 'roleDefinitionId'],
            message: 'Role version must belong to its enclosing Role definition',
          });
        }
        const coordinate = `${version.roleDefinitionId}:${version.version}`;
        if (roleVersionIds.has(version.id) || roleCoordinates.has(coordinate)) {
          ctx.addIssue({
            code: 'custom',
            path: ['roleTemplates', templateIndex, 'versions', versionIndex],
            message: `duplicate immutable Role version "${version.id}" or version coordinate "${coordinate}"`,
          });
        }
        roleVersionIds.add(version.id);
        roleCoordinates.add(coordinate);
      }
    }
    for (const [personaIndex, persona] of (pkg.personaTemplates ?? []).entries()) {
      if (!roleVersionIds.has(persona.roleVersionId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['personaTemplates', personaIndex, 'roleVersionId'],
          message: `Persona template references unknown packaged Role version "${persona.roleVersionId}"`,
        });
      }
    }

    // Every package-internal flow reference must resolve to a packaged flow.
    const flowIds = new Set(pkg.flows.map((f) => f.flow.id));
    const modelIds = new Set(pkg.models.map(({ id }) => id));
    pkg.plannedExecutions.forEach((pe, i) => {
      if (pe.modelId === undefined ? !flowIds.has(pe.flowId) : !modelIds.has(pe.modelId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['plannedExecutions', i, pe.modelId === undefined ? 'flowId' : 'modelId'],
          message: `plannedExecution "${pe.name}" references unknown ${pe.modelId === undefined ? `flow id "${pe.flowId}"` : `model id "${pe.modelId}"`}`,
        });
      }
    });
    pkg.flows.forEach((f, i) => {
      for (const ref of f.references?.flowIds ?? []) {
        if (!flowIds.has(ref)) {
          ctx.addIssue({
            code: 'custom',
            path: ['flows', i, 'references', 'flowIds'],
            message: `flow "${f.flow.name}" references unknown subflow id "${ref}"`,
          });
        }
      }
    });
  });
