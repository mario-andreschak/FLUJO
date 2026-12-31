import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { HARNESS_ERROR_CODES, HARNESS_REASONS, type HarnessErrorCode } from '@/shared/types/harness';
import { DEFAULT_HARNESS_RUBRIC, type HarnessPolicy, type HarnessProfile, type HarnessTarget } from '@/shared/types/harnessIntegration';

export interface ModelOption { id: string; label: string; name: string }
export interface TargetOption { id: string; label: string; target: HarnessTarget; prompt: string; modelId?: string; tools: string[]; apps?: string[]; }
export interface ProfileView extends HarnessProfile { queue: { pendingTasks: number; experimentId?: string; nextRunAt?: number } }
export type ProfileAction = { action: 'configure'; target: HarnessTarget; policy: HarnessPolicy }
  | { action: 'activate'; profileId: string; versionId: string };

/** What went wrong: a known reason has a text in every language, and what the machine said goes under Details. */
export interface Problem { code?: string; details: string }
class HarnessRequestError extends Error {
  constructor(message: string, public readonly code?: string) { super(message); }
}
export const problemOf = (cause: unknown): Problem => ({
  code: cause instanceof HarnessRequestError ? cause.code : undefined, details: cause instanceof Error ? cause.message : String(cause),
});

export async function harnessRequest<T>(workspace: string, path: string, options: { method?: 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const { body, signal, method = body === undefined ? undefined : 'POST' } = options;
  const response = await fetch(withWorkspaceUrl(`/api/harness${path}`, workspace), { method, signal,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HarnessRequestError(data.error ?? `HTTP ${response.status}`, data.code);
  return data as T;
}

/** An app and its tool, as people read them. */
export const toolName = (tool: string) => tool.replace('::', ' · ');

export const errorKey = (code: string | undefined): TranslationKey =>
  HARNESS_ERROR_CODES.includes(code as HarnessErrorCode) ? `harness.error.${code as HarnessErrorCode}` : 'harness.error.other';

/** The AI gets the default in English; people read it in their language. */
export const shownRubric = (rubric: string | undefined, t: (key: TranslationKey) => string) =>
  rubric === DEFAULT_HARNESS_RUBRIC ? t('harness.rubric.default') : rubric ?? '';

/** Tests from before October 2026 keep their reason as an English sentence. */
export const reasonKey = (reason: string): TranslationKey | undefined =>
  HARNESS_REASONS.includes(reason as typeof HARNESS_REASONS[number]) ? `harness.reason.${reason as typeof HARNESS_REASONS[number]}` : undefined;
