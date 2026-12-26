import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Model } from '@/shared/types/model';

export const ownerId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().nonnegative();
export const NativeAccountProfileSchema = z.object({
  verifiedCliVersion: z.literal('0.157.1'), verifiedCliSha256: digest,
  verifiedCliPath: z.string().min(1), verifiedModelCatalogPath: z.string().min(1),
  verifiedModelCatalogSha256: digest,
}).strict();
export const BudgetSchema = z.object({
  // Explicit owner decisions. There are deliberately no inferred/default limits.
  maxModelSteps: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
}).strict();
export const ApprovalSchema = z.object({ ownerId, credentialId: ownerId, policyRevision: digest }).strict();
export const AccountSchema = z.object({
  id: ownerId, ownerId, modelId: ownerId,
  kind: z.enum(['openai', 'codex']),
  modelDigest: digest,
  credential: z.string(),
  nativeProfile: NativeAccountProfileSchema.optional(),
  nativeAccountScope: digest.optional(),
  routingHeaders: z.partialRecord(z.enum(['openai-organization', 'openai-project', 'http-referer', 'x-title']), z.string()),
  state: z.enum(['pending', 'active', 'revoked']), approval: ApprovalSchema,
  createdAt: time, updatedAt: time,
}).strict().superRefine((account, context) => {
  if (account.kind === 'codex'
    ? account.credential !== '' || !account.nativeProfile || !account.nativeAccountScope
      || Object.keys(account.routingHeaders).length > 0
    : account.nativeProfile !== undefined || account.nativeAccountScope !== undefined) {
    context.addIssue({ code: 'custom', message: 'Invalid account authentication route' });
  }
});
export const EnrollmentSchema = z.object({
  id: ownerId, workspace: ownerId, ownerId, personaId: ownerId, taskId: ownerId,
  accountId: ownerId, modelId: ownerId, workerAuthorizationDigest: digest,
  budget: BudgetSchema, approval: ApprovalSchema,
  allowedTools: z.array(z.enum(['worker_read_file', 'worker_write_file', 'worker_list_dir', 'worker_command'])),
  // A command is authorized by its exact final text, not by a shell executable name.
  commands: z.array(z.string().min(1).max(16384)),
  directory: z.string().optional(),
  state: z.enum(['active', 'revoked']), createdAt: time, updatedAt: time,
}).strict();
export const StepSchema = z.object({
  id: ownerId, enrollmentId: ownerId, accountId: ownerId,
  kind: z.enum(['model', 'native', 'tool']), originalRunId: ownerId,
  leaseId: ownerId, modelDigest: digest,
  nodeId: z.string().min(1).max(512).optional(), ordinal: time.optional(),
  authorityDigest: digest.optional(), urlDigest: digest.optional(), routingDigest: digest.optional(),
  maxOutputTokens: time.nullable().optional(),
  state: z.enum(['issued', 'sending', 'completed', 'rejected', 'aborted', 'unknown']),
  operation: z.string().optional(), bodyDigest: digest.optional(), headersDigest: digest.optional(),
  argsDigest: digest.optional(), tool: z.string().optional(), nativeRunId: z.string().optional(),
  senderId: ownerId.optional(), status: z.number().int().optional(),
  // Missing counters and unavailable billing stay unknown, never synthetic zero.
  usage: z.object({ inputTokens: time.nullable(), outputTokens: time.nullable() }).strict().nullable(),
  createdAt: time, updatedAt: time,
}).strict();
/** Historical read provenance is written only by genuine dispatcher capture,
 * before Source receives a runtime capability. It is never an inference grant. */
export const OriginalOwnerRunSchema = z.object({
  id: ownerId, enrollmentId: ownerId, ownerId, workspace: ownerId,
  personaId: ownerId, taskId: ownerId, activityId: ownerId, dispatchId: ownerId, revisionId: ownerId,
  conversationId: z.string().min(1).max(256), runId: z.string().min(1).max(256),
  modelId: ownerId, modelDigest: digest, flowId: z.string().min(1).max(512), planDigest: digest,
  createdAt: time,
}).strict();
/** What the entries that have left the record still count for: the budget they used, and the call-sites
 * of the current run that must not be sent a second time, as [node, first ordinal, last ordinal]. */
export const ClosedStepsSchema = z.object({
  modelSteps: time, outputTokens: time.nullable(),
  run: z.object({ id: ownerId, admitted: z.boolean(), spent: z.array(z.tuple([z.string().min(1).max(512), time, time])) }).strict().optional(),
}).strict();
const uniqueIds = <T extends { id: string }>(schema: z.ZodType<T>) => z.array(schema)
  .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate owner record identity');
/** Everything one task needs: its grants, the entries that are still open, and what the closed ones used. */
export const TaskBookSchema = z.object({
  version: z.literal(1), enrollments: uniqueIds(EnrollmentSchema), steps: uniqueIds(StepSchema),
  closed: z.record(ownerId, ClosedStepsSchema).optional(),
}).strict();
export const AccountBookSchema = z.object({ version: z.literal(2), accounts: uniqueIds(AccountSchema) }).strict();
export const RunBookSchema = z.object({ version: z.literal(1), runs: uniqueIds(OriginalOwnerRunSchema) }).strict();
/** The single file of FLUJO up to 3.51: accounts, grants, every step and every run ever made. */
export const SingleBookSchema = z.object({
  version: z.literal(1), accounts: uniqueIds(AccountSchema), enrollments: uniqueIds(EnrollmentSchema),
  steps: uniqueIds(StepSchema), runs: uniqueIds(OriginalOwnerRunSchema).optional(),
}).strict();
export type OriginalOwnerAccount = z.infer<typeof AccountSchema>;
export type OriginalOwnerEnrollment = z.infer<typeof EnrollmentSchema>;
export type OriginalOwnerStep = z.infer<typeof StepSchema>;
export type ClosedOriginalOwnerSteps = z.infer<typeof ClosedStepsSchema>;
export type OriginalOwnerTask = Pick<OriginalOwnerEnrollment, 'personaId' | 'taskId'>;
/** The accounts together with the records of one task. */
export type OriginalOwnerBook = Pick<z.infer<typeof AccountBookSchema>, 'accounts'> & Omit<z.infer<typeof TaskBookSchema>, 'version'>;
export type OriginalOwnerRun = z.infer<typeof OriginalOwnerRunSchema>;
export function ownerDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function bytesDigest(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}
/** Same immutable native model projection used by the Source host. Credentials are excluded. */
export function nativeModelPlan(model: Model) {
  return { id: model.id, name: model.name, adapter: model.adapter, provider: model.provider,
    maxTurns: model.maxTurns, temperature: model.temperature, reasoningEffort: model.reasoningEffort,
    fallbackPolicy: model.fallbackPolicy };
}
export function accountModelPlan(model: Model) {
  return { ...nativeModelPlan(model), baseUrl: model.baseUrl, maxTokens: model.maxTokens,
    reasoningSchema: model.reasoningSchema, promptTemplate: model.promptTemplate,
    supportedParameters: model.supportedParameters, supportsTools: model.supportsTools,
    ownerCredentialBinding: model.ownerCredentialBinding };
}
const errorRoot = globalThis as typeof globalThis & { __flujoOriginalOwnerErrors?: WeakSet<object> };
const errors = errorRoot.__flujoOriginalOwnerErrors ??= new WeakSet<object>();
export class OriginalOwnerError extends Error {
  constructor(readonly code: string, readonly status = 403, message = code) {
    super(message); this.name = 'OriginalOwnerError'; errors.add(this);
  }
  static [Symbol.hasInstance](value: unknown): boolean {
    return Boolean(value && typeof value === 'object' && errors.has(value));
  }
}
export const OWNER_ACCOUNT_MISSING = 'original_owner_account_missing';
export function refuse(code = 'original_owner_refused', message = code): never { throw new OriginalOwnerError(code, 403, message); }
