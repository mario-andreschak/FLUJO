import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { resolveOwnerRequest, type OwnerRequestAuthorization } from '@/backend/services/security/ownerAccess';
import { readOwnerPolicy, ownerPolicyRevision } from '@/backend/services/security/ownerPolicy';
import { ownerHasScopes, type OwnerPolicy } from '@/backend/services/security/ownerCredentials';
import { modelService } from '@/backend/services/model';
import { encryptApiKey, resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { resolveCompletionAdapterRoute } from '@/backend/services/model/adapters/completionRoute';
import { getPersonaWorkItem } from '@/backend/services/enduringAgents/store';
import { getCurrentWorkspace } from '@/utils/workspace';
import { originalNativeAccountAttestation } from './nativeAccount';
import { mutateOriginalOwnerBook, flushOriginalOwnerBook, readOriginalOwnerBooks, readOriginalOwnerBook } from './store';
import { usedBudget } from './record';
import { ownerId, BudgetSchema, bytesDigest, ownerDigest, accountModelPlan, refuse,
  type OriginalOwnerAccount, type OriginalOwnerEnrollment } from './types';
import { placeOfModel } from '@/backend/services/sharedValues/places';

const routing = z.partialRecord(z.enum(['openai-organization', 'openai-project', 'http-referer', 'x-title']),
  z.string().max(4096).refine(value => !/[\r\n\0]/.test(value)));
export const AccountInput = z.object({ modelId: ownerId, routingHeaders: routing }).strict();
export const EnrollmentInput = z.object({ personaId: ownerId, taskId: ownerId, accountId: ownerId,
  budget: BudgetSchema, allowedTools: z.array(z.enum(['worker_read_file','worker_write_file','worker_list_dir','worker_command'])),
  commands: z.array(z.string().min(1).max(16384)), directory: z.string().optional(),
}).strict();
async function administration(request: Request): Promise<OwnerRequestAuthorization> {
  const resolved = await resolveOwnerRequest(request, ['control:admin', 'secrets:read'], { requireBearer: true });
  if (!resolved.ok) refuse('original_owner_administration_required');
  if (resolved.authorization.principal.workspaceId
    && resolved.authorization.principal.workspaceId !== getCurrentWorkspace()) refuse('original_owner_workspace_mismatch');
  return resolved.authorization;
}
async function assertAdministrator(auth: OwnerRequestAuthorization) {
  if (await auth.recheck()) refuse('original_owner_administrator_revoked');
}
/** One owner policy read; the returned check needs no further I/O, so it can run right before an effect. */
export async function readOriginalApprovalCheck(): Promise<(approval: OriginalOwnerAccount['approval']) => void> {
  const filename = process.env.FLUJO_OWNER_AUTH_FILE;
  if (!filename) return () => refuse('original_owner_policy_required');
  let policy: OwnerPolicy;
  try { policy = await readOwnerPolicy(filename); }
  catch (error) { return () => { throw error; }; }
  return approval => {
    const credential = policy.credentials.find(value => value.id === approval.credentialId);
    if (policy.ownerId !== approval.ownerId || ownerPolicyRevision(policy) !== approval.policyRevision
      || !credential || credential.revokedAt !== null || credential.expiresAt <= Date.now()
      || credential.issuedAt > Date.now()
      || (credential.workspaceId && credential.workspaceId !== getCurrentWorkspace())
      || !ownerHasScopes({ ownerId: policy.ownerId, credentialId: credential.id, scopes: credential.scopes },
        ['control:admin', 'secrets:read'])) refuse('original_owner_approval_revoked');
  };
}
export async function assertOriginalApproval(approval: OriginalOwnerAccount['approval']): Promise<void> {
  (await readOriginalApprovalCheck())(approval);
}
/** Transfer one actual configured model credential into the private owner account. */
export async function createOriginalOwnerAccount(request: Request, input: unknown) {
  const auth = await administration(request), parsed = AccountInput.parse(input);
  // Catalog edits take the catalog lock before the owner journal.
  return modelService.withOwnerCatalogUpdate(updateModel => mutateOriginalOwnerBook(null, async book => {
    await assertAdministrator(auth);
    const model = await modelService.getModel(parsed.modelId);
    if (!model || model.fallbackPolicy) refuse('original_owner_model_unavailable');
    const native = model.adapter === 'codex-cli';
    if (!native && resolveCompletionAdapterRoute(model) !== 'openai') refuse('original_owner_adapter_unsupported');
    const approval = { ownerId: auth.principal.ownerId, credentialId: auth.principal.credentialId,
      policyRevision: auth.principal.policyRevision };
    const previous = book.accounts.find(value => value.modelId === model.id
      && value.ownerId === auth.principal.ownerId && value.state !== 'revoked');
    if (native) {
      if (Object.keys(parsed.routingHeaders).length) refuse('original_owner_native_routing_forbidden');
      const attestation = await originalNativeAccountAttestation(model);
      await assertAdministrator(auth);
      if (previous) {
        if (previous.kind !== 'codex' || previous.modelDigest !== ownerDigest(accountModelPlan(model))
          || ownerDigest(previous.nativeProfile) !== ownerDigest(attestation.nativeProfile)
          || previous.nativeAccountScope !== attestation.nativeAccountScope) {
          refuse('original_owner_native_account_changed');
        }
        previous.approval = approval; previous.updatedAt = Date.now();
        return { id: previous.id, modelId: model.id, kind: previous.kind, state: previous.state };
      }
      const now = Date.now(), id = randomUUID();
      book.accounts.push({ id, ownerId: auth.principal.ownerId, modelId: model.id, kind: 'codex',
        modelDigest: ownerDigest(accountModelPlan(model)), credential: '', routingHeaders: {},
        ...attestation, state: 'active', approval, createdAt: now, updatedAt: now });
      return { id, modelId: model.id, kind: 'codex', state: 'active' };
    }
    if (previous) {
      const binding = { ownerId: previous.ownerId, credentialId: previous.id };
      const bound = { ...model, ApiKey: '', ownerCredentialBinding: binding };
      if (ownerDigest(accountModelPlan(bound)) !== previous.modelDigest
        || ownerDigest(parsed.routingHeaders) !== ownerDigest(previous.routingHeaders)) {
        refuse('original_owner_pending_account_changed');
      }
      if (model.ownerCredentialBinding) {
        if (model.ownerCredentialBinding.ownerId !== binding.ownerId
          || model.ownerCredentialBinding.credentialId !== binding.credentialId || model.ApiKey !== '') {
          refuse('original_owner_model_binding_changed');
        }
      } else {
        if (previous.state !== 'pending'
          || await resolveAndDecryptApiKey(model.ApiKey, 'compared-here') !== await resolveAndDecryptApiKey(previous.credential, 'compared-here')) {
          refuse('original_owner_pending_credential_changed');
        }
        await assertAdministrator(auth);
        const saved = await updateModel(bound);
        if (!saved.success) refuse('original_owner_model_binding_failed');
      }
      await assertAdministrator(auth);
      previous.approval = approval; previous.state = 'active'; previous.updatedAt = Date.now();
      return { id: previous.id, modelId: model.id, kind: previous.kind, state: previous.state };
    }
    if (model.ownerCredentialBinding) refuse('original_owner_model_unavailable');
    const key = await resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model));
    if (!key?.trim() || key.startsWith('${global:') || key.startsWith('encrypted:')) {
      refuse('original_owner_credential_unavailable');
    }
    const id = randomUUID(), now = Date.now();
    const bound = { ...model, ApiKey: '', ownerCredentialBinding: { ownerId: auth.principal.ownerId, credentialId: id } };
    const account: OriginalOwnerAccount = { id, ownerId: auth.principal.ownerId, modelId: model.id,
      kind: 'openai', modelDigest: ownerDigest(accountModelPlan(bound)),
      credential: await encryptApiKey(key), routingHeaders: parsed.routingHeaders,
      state: 'pending', approval, createdAt: now, updatedAt: now };
    book.accounts.push(account); await flushOriginalOwnerBook();
    await assertAdministrator(auth);
    const result = await updateModel(bound);
    if (!result.success) refuse('original_owner_model_binding_failed');
    await assertAdministrator(auth);
    const current = await modelService.getModel(model.id);
    if (!current || ownerDigest(accountModelPlan(current)) !== account.modelDigest
      || current.ApiKey !== '') refuse('original_owner_model_binding_changed');
    account.state = 'active'; account.updatedAt = Date.now();
    return { id, modelId: model.id, kind: account.kind, state: account.state };
  }));
}
export async function enrollOriginalOwnerTask(request: Request, input: unknown) {
  const auth = await administration(request), parsed = EnrollmentInput.parse(input);
  return mutateOriginalOwnerBook(parsed, async book => {
    await assertAdministrator(auth);
    const task = await getPersonaWorkItem(parsed.personaId, parsed.taskId);
    const account = book.accounts.find(value => value.id === parsed.accountId && value.state === 'active');
    if (!task || task.personaId !== parsed.personaId || (!task.goal && !task.parentGoalId)
      || ['completed','cancelled'].includes(task.status) || !account || account.ownerId !== auth.principal.ownerId) {
      refuse('original_owner_enrollment_refused');
    }
    await assertOriginalApproval(account.approval);
    // The restricted CLI does not expose a hard output-token limit or an
    // owner-fenced per-inference counter. Never silently ignore a finite budget.
    if (account.kind === 'codex'
      && (parsed.budget.maxModelSteps !== null || parsed.budget.maxOutputTokens !== null)) {
      refuse('original_owner_native_budget_unsupported');
    }
    if (book.enrollments.some(value => value.state === 'active')) refuse('original_owner_task_already_enrolled');
    if (book.steps.some(step => ['sending', 'unknown'].includes(step.state))) refuse('original_owner_outcome_unresolved');
    if (parsed.allowedTools.length && !parsed.directory) refuse('original_owner_tool_directory_required');
    if (parsed.commands.length && !parsed.allowedTools.includes('worker_command')) refuse('original_owner_command_not_granted');
    const secret = randomBytes(32).toString('base64url'), now = Date.now();
    const enrollment: OriginalOwnerEnrollment = { ...parsed, id: randomUUID(), workspace: getCurrentWorkspace(),
      ownerId: auth.principal.ownerId, modelId: account.modelId,
      workerAuthorizationDigest: bytesDigest(`Bearer ${secret}`), state: 'active',
      approval: { ownerId: auth.principal.ownerId, credentialId: auth.principal.credentialId,
        policyRevision: auth.principal.policyRevision }, createdAt: now, updatedAt: now };
    book.enrollments.push(enrollment); await assertAdministrator(auth);
    return { id: enrollment.id, workerAuthorization: `Bearer ${secret}` };
  });
}
export async function revokeOriginalOwnerRecord(request: Request, id: string) {
  ownerId.parse(id); const auth = await administration(request);
  const enrolled = (await readOriginalOwnerBooks()).flatMap(book => book.enrollments).find(item => item.id === id);
  return mutateOriginalOwnerBook(enrolled ?? null, async book => {
    await assertAdministrator(auth);
    const value = book.enrollments.find(item => item.id === id) ?? book.accounts.find(item => item.id === id);
    if (!value || value.ownerId !== auth.principal.ownerId) refuse('original_owner_record_not_found');
    value.state = 'revoked'; value.updatedAt = Date.now(); return { id, state: value.state };
  });
}
export async function listOriginalOwnerRecords(request: Request) {
  const auth = await administration(request), { accounts } = await readOriginalOwnerBook(null), books = await readOriginalOwnerBooks();
  await assertAdministrator(auth);
  const owned = (item: { ownerId: string }) => item.ownerId === auth.principal.ownerId;
  return { accounts: accounts.filter(owned).map(({id, modelId, kind, state}) => ({id, modelId, kind, state})),
    enrollments: books.flatMap(book => book.enrollments.filter(owned)
      .map(({id, personaId, taskId, modelId, state, budget}) => ({id, personaId, taskId, modelId, state, budget, used: usedBudget(book, id)}))),
    steps: books.flatMap(book => book.steps.filter(step => book.enrollments.some(item => item.id === step.enrollmentId && owned(item)))
      .map(({id, enrollmentId, kind, state, status, usage}) => ({id, enrollmentId, kind, state, status, usage}))) };
}
