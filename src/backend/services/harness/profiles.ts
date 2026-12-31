import { flowService } from '@/backend/services/flow';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { activateBehaviorBindingRevision, createBehaviorRevision, getBehaviorBinding, listBehaviorRevisions } from '@/backend/services/enduringAgents/store';
import { BehaviorRevisionSchema, BEHAVIOR_REVISION_SCHEMA_VERSION } from '@/shared/types/enduringAgent';
import { behaviorRevisionId, hashBehaviorFlow } from '@/backend/services/enduringAgents/behaviorRevisions';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import {
  HarnessTargetSchema, HarnessPolicySchema, type HarnessEventAction, type HarnessProfile, type HarnessRuntimeSnapshot,
  type HarnessTarget, type HarnessVersion,
} from '@/shared/types/harnessIntegration';
import type { HarnessRun } from '@/shared/types/harness';
import { captureHarnessTarget, harnessCandidateFlow, harnessTargetId, harnessTargetPrompt } from './targets';
import { harnessDigest } from './executionScope';
import { assertHarnessEnabled, HarnessError } from './errors';

const COLLECTION = 'harness-profiles';
const INDEX = 'harness-target-index';
export type HarnessOwner = { kind: 'flow'; flowId: string } | { kind: 'persona'; personaId: string; behaviorId: string };
const ownerKey = (target: HarnessOwner) => harnessDigest(target.kind === 'flow'
  ? { kind: target.kind, flowId: target.flowId } : { kind: target.kind, personaId: target.personaId, behaviorId: target.behaviorId });
export const listHarnessProfiles = () => listCollectionItems<HarnessProfile>(COLLECTION);
export const getHarnessProfile = (id: string) => loadCollectionItem<HarnessProfile | null>(COLLECTION, id, null);
export async function harnessProfilesForTarget(target: HarnessOwner) {
  const ids = await loadCollectionItem<string[]>(INDEX, ownerKey(target), []);
  const profiles = await Promise.all(ids.map(getHarnessProfile));
  return profiles.filter((profile): profile is HarnessProfile => Boolean(profile && ownerKey(profile.target) === ownerKey(target)));
}
const profileLock = <T>(id: string, task: () => Promise<T>) => withWorkspaceRuntimeLock(harnessDigest({ lock: 'profile', id }), task);

export async function saveHarnessProfile(profile: HarnessProfile) {
  const key = ownerKey(profile.target);
  await withWorkspaceRuntimeLock(harnessDigest({ lock: 'target-index', id: key }), async () => {
    const ids = await loadCollectionItem<string[]>(INDEX, key, []);
    if (!ids.includes(profile.id)) await saveCollectionItem(INDEX, key, [...ids, profile.id]);
  });
  profile.updatedAt = Math.max(Date.now(), profile.updatedAt + 1);
  await saveCollectionItem(COLLECTION, profile.id, profile);
}
export async function updateHarnessProfile(id: string, change: (profile: HarnessProfile) => void) {
  await profileLock(id, async () => {
    const profile = await getHarnessProfile(id);
    if (!profile) return;
    change(profile);
    await saveHarnessProfile(profile);
  });
}
/** Removes what FLUJO kept about improving one step, once its agent is gone. */
export const deleteHarnessProfile = (id: string) => profileLock(id, async () => {
  const profile = await getHarnessProfile(id);
  if (!profile) return;
  const key = ownerKey(profile.target);
  await withWorkspaceRuntimeLock(harnessDigest({ lock: 'target-index', id: key }), async () => {
    const others = (await loadCollectionItem<string[]>(INDEX, key, [])).filter(other => other !== id);
    await (others.length ? saveCollectionItem(INDEX, key, others) : deleteCollectionItem(INDEX, key));
  });
  await deleteCollectionItem(COLLECTION, id);
});
function event(profile: HarnessProfile, action: HarnessEventAction, versionId?: string, experimentId?: string) {
  profile.events.push({ at: Date.now(), action, versionId, experimentId });
}

function matchesRuntimeSource(profile: HarnessProfile, runtime: HarnessRuntimeSnapshot, version: HarnessVersion | undefined): boolean {
  if (!version) return false;
  return profile.target.kind === 'persona'
    ? version.behaviorRevisionId === runtime.baseRevision
    : version.prompt === harnessTargetPrompt(runtime.flow, profile.target.nodeId);
}

/** Someone may have edited the agent since. Its instructions of now become a version too, so they are never lost. */
function followSource(profile: HarnessProfile, runtime: HarnessRuntimeSnapshot) {
  const prompt = harnessTargetPrompt(runtime.flow, profile.target.nodeId);
  const isSource = (version: HarnessVersion | undefined) => matchesRuntimeSource(profile, runtime, version);
  if (isSource(profile.versions.find(version => version.id === profile.activeVersionId))) return;
  let version = profile.versions.findLast(isSource);
  if (!version) {
    version = { id: harnessDigest({ target: profile.target, source: profile.target.kind === 'persona' ? runtime.baseRevision : prompt }),
      createdAt: Date.now(), prompt, ...(profile.target.kind === 'persona' ? { behaviorRevisionId: runtime.baseRevision } : {}) };
    profile.versions.push(version);
    event(profile, 'baseline_captured', version.id);
  }
  profile.activeVersionId = version.id;
}

export async function syncHarnessProfile(id: string): Promise<HarnessProfile | null> {
  const current = await getHarnessProfile(id);
  if (!current) return null;
  const check = await captureHarnessTarget(current.target, undefined, 'source').catch(() => undefined);
  if (!check || matchesRuntimeSource(current, check, current.versions.find(version => version.id === current.activeVersionId))) return current;
  return profileLock(id, async () => {
    const profile = await getHarnessProfile(id);
    if (!profile) return null;
    const runtime = await captureHarnessTarget(profile.target, undefined, 'source').catch(() => undefined);
    if (!runtime) return profile;
    const beforeActive = profile.activeVersionId, beforeCount = profile.versions.length;
    followSource(profile, runtime);
    if (profile.activeVersionId !== beforeActive || profile.versions.length !== beforeCount) await saveHarnessProfile(profile);
    return profile;
  });
}

export async function listSyncedHarnessProfiles(): Promise<HarnessProfile[]> {
  const profiles = await listHarnessProfiles();
  return (await Promise.all(profiles.map(({ id }) => syncHarnessProfile(id)))).filter((profile): profile is HarnessProfile => profile !== null);
}

export async function configureHarnessProfile(rawTarget: unknown, rawPolicy: unknown) {
  await assertHarnessEnabled();
  const target = HarnessTargetSchema.parse(rawTarget), policy = HarnessPolicySchema.parse(rawPolicy);
  const id = harnessTargetId(target);
  return withWorkspaceRuntimeLock(harnessDigest({ lock: 'target-config', id: ownerKey(target) }), async () => {
    const runtime = await captureHarnessTarget(target, undefined, policy.automatic ? 'evaluation' : 'source');
    if (policy.automatic) {
      // Two steps that improve themselves at once would each be measured against an agent that keeps changing.
      for (const other of await harnessProfilesForTarget(target)) {
        if (other.id === id || !other.policy.automatic) continue;
        await updateHarnessProfile(other.id, profile => { profile.policy.automatic = false; event(profile, 'automatic_disabled'); });
      }
    }
    return profileLock(id, async () => {
      const profile = await getHarnessProfile(id)
        ?? { id, target, policy, updatedAt: 0, versions: [], activeVersionId: '', events: [] };
      followSource(profile, runtime);
      if (policy.automatic !== profile.policy.automatic || (policy.automatic && !profile.updatedAt)) {
        event(profile, policy.automatic ? 'automatic_enabled' : 'automatic_disabled');
      }
      profile.policy = policy;
      profile.lastErrorCode = undefined;
      await saveHarnessProfile(profile);
      return profile;
    });
  });
}

/** Chats that are at work keep the agent they started with. */
async function activateWithinLock(profile: HarnessProfile, version: HarnessVersion, automatic: boolean) {
  const { target } = profile;
  const runtime = await captureHarnessTarget(target, undefined, 'source');
  followSource(profile, runtime);
  if (profile.activeVersionId !== version.id) {
    if (runtime.authoredFlow) {
      version.authoredFlow = { flowRef: runtime.authoredFlow.flowRef, contentHash: runtime.authoredFlow.contentHash };
    }
    profile.pendingActivation = { versionId: version.id };
    await saveHarnessProfile(profile);
    if (target.kind === 'persona') {
      await activateBehaviorBindingRevision({ personaId: target.personaId, behaviorId: target.behaviorId,
        revisionId: version.behaviorRevisionId!, expectedActiveRevisionId: runtime.baseRevision });
    } else {
      const current = (await flowService.readFlowExecutionSnapshot(target.flowId))?.flow;
      if (!current) throw new HarnessError('This agent is no longer there.', 404, 'agent-gone');
      const saved = await flowService.saveFlow(harnessCandidateFlow({ target, flow: current }, version.prompt));
      if (!saved.success) throw new HarnessError('The agent could not be saved. Try it again.', 500, 'not-saved');
    }
    profile.activeVersionId = version.id;
  }
  version.activatedAt ??= Date.now();
  profile.pendingActivation = undefined;
  profile.lastErrorCode = undefined;
  event(profile, automatic ? 'auto_activated' : 'activated', version.id, version.experimentId);
  await saveHarnessProfile(profile);
  return profile;
}

export async function activateHarnessVersion(id: string, versionId: string) {
  await assertHarnessEnabled();
  return profileLock(id, async () => {
    const profile = await getHarnessProfile(id);
    const version = profile?.versions.find(item => item.id === versionId);
    if (!profile || !version) throw new HarnessError('This version is no longer there.', 404, 'version-gone');
    // A person's choice stays until they switch automatic improvement on again.
    profile.policy.automatic = false;
    return activateWithinLock(profile, version, false);
  });
}

/** Puts the better instructions of a finished test into the agent as it is now; everything else of the agent stays. */
export async function publishHarnessVersion(run: HarnessRun, automatic = false) {
  await assertHarnessEnabled();
  const selected = run.candidates.find(item => item.id === run.selectedId)!;
  return profileLock(run.profileId!, async () => {
    const profile = await getHarnessProfile(run.profileId!);
    if (!profile) throw new HarnessError('This agent is no longer there.', 404, 'agent-gone');
    if (automatic && !profile.policy.automatic) throw new HarnessError('Automatic improvement was switched off.', 409, 'stopped');
    let version = profile.versions.find(item => item.experimentId === run.id);
    // Asking twice must not undo that a person went back in between.
    if (version?.activatedAt) return profile;
    if (!automatic) profile.policy.automatic = false;
    if (!version) {
      const runtime = await captureHarnessTarget(profile.target, undefined, 'source');
      // What a person wrote while the test ran is newer than what the test improved.
      if (automatic && harnessTargetPrompt(runtime.flow, profile.target.nodeId) !== run.input.basePrompt) {
        throw new HarnessError('The instructions were changed while they were being improved.', 409, 'agent-changed');
      }
      followSource(profile, runtime);
      version = { id: harnessDigest({ profile: profile.id, experiment: run.id, prompt: selected.promptHash }),
        createdAt: Date.now(), parentId: profile.activeVersionId, experimentId: run.id, label: run.input.name, prompt: selected.prompt,
        ...(profile.target.kind === 'persona' ? { behaviorRevisionId: await personaRevision(run, runtime, selected.prompt) } : {}) };
      profile.versions.push(version);
      event(profile, 'validated', version.id, run.id);
      await saveHarnessProfile(profile);
    }
    return activateWithinLock(profile, version, automatic);
  });
}

async function personaRevision(run: HarnessRun, runtime: HarnessRuntimeSnapshot, prompt: string): Promise<string> {
  const target = runtime.target as Extract<HarnessTarget, { kind: 'persona' }>;
  const binding = await getBehaviorBinding(target.behaviorId);
  if (!binding) throw new HarnessError('This agent is no longer there.', 404, 'agent-gone');
  const flow = harnessCandidateFlow(runtime, prompt), contentHash = hashBehaviorFlow(flow);
  const own = (await listBehaviorRevisions(target.personaId)).filter(item => item.behaviorId === binding.id);
  const written = own.find(item => item.source.kind === 'persona_override' && item.contentHash === contentHash
    && item.source.evidenceRefs?.includes(`harness:${run.id}`));
  if (written) return written.id;
  const ordinal = Math.max(0, ...own.map(item => item.revision)) + 1;
  return (await createBehaviorRevision(BehaviorRevisionSchema.parse({
    schemaVersion: BEHAVIOR_REVISION_SCHEMA_VERSION,
    id: behaviorRevisionId({ personaId: binding.personaId, behaviorId: binding.id, revision: ordinal, contentHash }),
    personaId: binding.personaId, behaviorId: binding.id, slotKey: binding.slotKey, revision: ordinal, contentHash,
    flowSnapshot: flow, createdAt: Date.now(), source: { kind: 'persona_override', parentRevisionId: binding.activeRevisionId,
      evidenceRefs: [`harness:${run.id}`], authoredFlowProvenance: runtime.authoredFlow },
  }))).id;
}

/** Called after the existing Persona administration path releases its Persona lock. */
export async function noteHarnessPersonaSelection(personaId: string, behaviorId: string, revisionId: string) {
  for (const item of await harnessProfilesForTarget({ kind: 'persona', personaId, behaviorId })) {
    const runtime = await captureHarnessTarget(item.target, undefined, 'source').catch(() => undefined);
    await updateHarnessProfile(item.id, profile => {
      profile.policy.automatic = false;
      profile.pendingActivation = undefined;
      const selected = profile.versions.find(version => version.behaviorRevisionId === revisionId);
      if (selected) {
        if (runtime?.authoredFlow) {
          selected.authoredFlow = { flowRef: runtime.authoredFlow.flowRef, contentHash: runtime.authoredFlow.contentHash };
        }
        profile.activeVersionId = selected.id;
      }
      event(profile, 'persona_selection', selected?.id);
    });
  }
}

/** Preserve explicit forward/backward selection until the authored source changes. */
export async function isHarnessBehaviorSelection(personaId: string, behaviorId: string, revisionId: string, authoredFlowRef: string, authoredHash: string) {
  const profiles = await harnessProfilesForTarget({ kind: 'persona', personaId, behaviorId });
  for (const profile of profiles) {
    const selected = profile.versions.find(item => (item.id === profile.activeVersionId || item.id === profile.pendingActivation?.versionId)
      && item.behaviorRevisionId === revisionId);
    if (selected?.behaviorRevisionId !== revisionId) continue;
    if (selected.authoredFlow) {
      if (selected.authoredFlow.flowRef === authoredFlowRef && selected.authoredFlow.contentHash === authoredHash) return true;
      continue;
    }
    const revisions = await listBehaviorRevisions(personaId);
    const evidence = revisions.find(item => item.id === revisionId)?.source;
    if (evidence?.kind === 'persona_override' && evidence.authoredFlowProvenance?.flowRef === authoredFlowRef
      && evidence.authoredFlowProvenance.contentHash === authoredHash) return true;
    // Baseline rollback is pinned by a validated descendant's authoring anchor.
    if (revisions.some(item => item.source.kind === 'persona_override' && item.source.parentRevisionId === revisionId
      && item.source.evidenceRefs?.some(ref => ref.startsWith('harness:'))
      && item.source.authoredFlowProvenance?.flowRef === authoredFlowRef
      && item.source.authoredFlowProvenance.contentHash === authoredHash)) return true;
  }
  return false;
}
