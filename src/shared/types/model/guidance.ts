/**
 * How much of FLUJO's own guidance a model gets (#1701).
 *
 * Full is FLUJO's text as it was before guidance levels existed, byte for
 * byte. Light leaves out the few lines added after small models failed
 * (#1190, #1191). A model gets Light only by the person's choice or by
 * recorded evidence for its family and route (`guidanceEvidence.ts`); small,
 * local and unknown models keep Full. Only FLUJO-owned text depends on the
 * level: author text, tool texts, approvals and limits never do.
 *
 * Model settings, the step preview and the run all decide the level here, so
 * they agree.
 */
import type { Model } from './model';
import { modelFamilyVersion, compareModelVersions } from './modelGenerations';
import { resolveModelAdapter, type ModelReasoningEffort } from './provider';
import { GUIDANCE_EVIDENCE, type GuidanceEvidenceRow, type GuidanceRouteGroup } from './guidanceEvidence';
import type { GuidanceLevel } from './guidanceChoice';

export { GUIDANCE_CHOICES, GUIDANCE_LEVELS, isGuidanceChoice, type GuidanceChoice, type GuidanceLevel } from './guidanceChoice';

export type GuidanceReason =
  | { kind: 'choice' }
  | { kind: 'policyMember'; modelId: string }
  | { kind: 'ownServer' }
  | { kind: 'smallModel'; namePart: string }
  | { kind: 'belowMeasuredEffort'; evidence: GuidanceEvidenceRow }
  | { kind: 'measured'; evidence: GuidanceEvidenceRow }
  | { kind: 'newerVersion'; evidence: GuidanceEvidenceRow }
  /** A smaller model of the same generation on the same route group was measured. */
  | { kind: 'covered'; evidence: GuidanceEvidenceRow }
  | { kind: 'notMeasured' }
  /** A Harness Lab comparison variant runs at this level; never saved. */
  | { kind: 'comparison' };

export interface ResolvedGuidance {
  level: GuidanceLevel;
  reason: GuidanceReason;
}

/** Vendor and gateway hosts. Any other address on an OpenAI-compatible connection is a server the person runs. */
const VENDOR_HOSTS = [
  'api.openai.com', 'openrouter.ai', 'router.requesty.ai', 'api.martllm.com', 'api.x.ai',
  'generativelanguage.googleapis.com', 'api.anthropic.com', 'api.mistral.ai', 'openai.azure.com',
];

function ownServer(model: Pick<Model, 'provider' | 'adapter' | 'baseUrl'>): boolean {
  if (model.provider === 'ollama' || model.provider === 'litellm') return true;
  if ((model.provider ?? 'openai') !== 'openai') return false;
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  if (adapter !== 'openai' && adapter !== 'openai-responses') return false;
  const address = model.baseUrl?.trim();
  if (!address) return false;
  try {
    const host = new URL(address).hostname.toLowerCase();
    return !VENDOR_HOSTS.some((vendor) => host === vendor || host.endsWith(`.${vendor}`));
  } catch {
    return true;
  }
}

const SMALL_NAME_PARTS = new Set(['haiku', 'luna', 'mini', 'nano', 'free']);
const SIZE_TAG = /^(\d+(?:\.\d+)?)b$/;
/** Size tags up to about this many billion parameters keep Full; larger sizes say nothing either way. */
const LARGEST_SMALL_SIZE = 70;

/**
 * The part of a model name that marks it small or fast: `haiku`, `luna`,
 * `mini`, `nano`, `flash-lite`, `:free`, or a size tag up to 70B. Parts are
 * split on `-`, `/`, `:` and `.`, so `gemini` and `minimax` are not "mini".
 */
export function smallModelNamePart(name: string): string | undefined {
  const parts = name.toLowerCase().split(/[-/:.]/).filter(Boolean);
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (SMALL_NAME_PARTS.has(part)) return part;
    if (part === 'flash' && parts[index + 1] === 'lite') return 'flash-lite';
    const size = SIZE_TAG.exec(part);
    if (size && Number(size[1]) <= LARGEST_SMALL_SIZE) return part;
  }
  return undefined;
}

/** Whether the name of a model marks it small or fast (`smallModelNamePart`). */
export const isSmallModel = (model: Pick<Model, 'name'>): boolean => smallModelNamePart(model.name) !== undefined;

export function guidanceRouteGroup(model: Pick<Model, 'provider' | 'adapter'>): GuidanceRouteGroup {
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  if (adapter === 'codex-cli') return 'codex';
  if (adapter === 'antigravity-cli') return 'antigravity';
  return 'direct';
}

const EFFORT_ORDER: readonly ModelReasoningEffort[] = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function belowMeasuredEffort(effort: ModelReasoningEffort | undefined, row: GuidanceEvidenceRow): boolean {
  if (!effort) return !row.measuredWithoutEffort;
  const index = EFFORT_ORDER.indexOf(effort);
  if (index === -1) return false;
  return index < EFFORT_ORDER.indexOf(row.lowestEffort);
}

function evidenceFor(model: Model, evidence: readonly GuidanceEvidenceRow[]): GuidanceReason | undefined {
  const parsed = modelFamilyVersion(model.name);
  if (!parsed) return undefined;
  const { family, version } = parsed;
  const group = guidanceRouteGroup(model);
  const own = evidence
    .filter((candidate) => candidate.family === family && candidate.routeGroup === group)
    .sort((a, b) => compareModelVersions(b.version, a.version))
    .find((candidate) => version === 'newest' || compareModelVersions(version, candidate.version) >= 0);
  const sibling = own || version === 'newest' ? undefined : evidence.find((candidate) => candidate.routeGroup === group
    && candidate.covers.includes(family) && compareModelVersions(version, candidate.version) === 0);
  const row = own ?? sibling;
  if (!row) return undefined;
  if (belowMeasuredEffort(model.reasoningEffort, row)) return { kind: 'belowMeasuredEffort', evidence: row };
  if (sibling) return { kind: 'covered', evidence: row };
  return version === 'newest' || compareModelVersions(version, row.version) > 0
    ? { kind: 'newerVersion', evidence: row }
    : { kind: 'measured', evidence: row };
}

/**
 * The guidance level for a model, first match wins: the person's choice; for
 * a fallback policy its most careful member, since the request is built
 * before FLUJO knows who answers; a server the person runs; a small or fast
 * model without evidence of its own; recorded evidence or a newer version of
 * a measured family on the same route; otherwise Full.
 */
export function resolveModelGuidance(
  model: Model,
  models: readonly Model[] = [],
  evidence: readonly GuidanceEvidenceRow[] = GUIDANCE_EVIDENCE,
): ResolvedGuidance {
  if (model.guidance === 'full' || model.guidance === 'light') return { level: model.guidance, reason: { kind: 'choice' } };
  if (model.fallbackPolicy) {
    let lightest: ResolvedGuidance | undefined;
    for (const id of model.fallbackPolicy.modelIds) {
      const member = models.find((candidate) => candidate.id === id && !candidate.fallbackPolicy);
      const resolved = member ? resolveModelGuidance(member, [], evidence) : undefined;
      if (!resolved || resolved.level === 'full') return { level: 'full', reason: { kind: 'policyMember', modelId: id } };
      lightest ??= resolved;
    }
    return lightest ?? { level: 'full', reason: { kind: 'notMeasured' } };
  }
  if (ownServer(model)) return { level: 'full', reason: { kind: 'ownServer' } };
  const recorded = evidenceFor(model, evidence);
  const small = smallModelNamePart(model.name);
  if (small && !recorded) return { level: 'full', reason: { kind: 'smallModel', namePart: small } };
  if (recorded) return { level: recorded.kind === 'belowMeasuredEffort' ? 'full' : 'light', reason: recorded };
  return { level: 'full', reason: { kind: 'notMeasured' } };
}
