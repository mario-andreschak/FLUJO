import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { HarnessPolicySchema, HarnessTargetSchema } from '@/shared/types/harnessIntegration';
import { configureHarnessProfile, activateHarnessVersion, listSyncedHarnessProfiles, syncHarnessProfile } from '@/backend/services/harness/profiles';
import { harnessTargetOptions } from '@/backend/services/harness/catalog';
import { getHarnessRun } from '@/backend/services/harness/service';
import { harnessQueueSummary, startHarnessWorker } from '@/backend/services/harness/worker';

export const HARNESS_TOOL_NAMES = ['list_harness_targets', 'configure_harness', 'read_harness_history', 'activate_harness_version'] as const;
export const isHarnessTool = (name: string) => (HARNESS_TOOL_NAMES as readonly string[]).includes(name);
export function harnessToolDefinitions(): Tool[] {
  return [
    { name: 'list_harness_targets', description: 'List the steps of saved agents, also of agents with memory, whose instructions FLUJO can improve, with the profile IDs and settings of those it already works on.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'configure_harness', description: 'Set how the instructions of one agent step are improved. automatic=true lets FLUJO test new instructions on recorded requests after chats and use a version that was better on requests it was not made from; false switches that off. Switching one step on switches the other steps of the same agent off. Use the exact target from list_harness_targets.', inputSchema: { type: 'object', properties: {
      target: z.toJSONSchema(HarnessTargetSchema), policy: z.toJSONSchema(HarnessPolicySchema, { io: 'input' }),
    }, required: ['target', 'policy'], additionalProperties: false } },
    { name: 'read_harness_history', description: 'Read all versions of the instructions of a step, which one is in use, what happened when, what waits, and with experimentId the full evidence of one test.', inputSchema: { type: 'object', properties: { profileId: { type: 'string' }, experimentId: { type: 'string' } }, required: ['profileId'], additionalProperties: false } },
    { name: 'activate_harness_version', description: 'Use any kept version of the instructions of a step, older or newer. The rest of the agent stays as it is. Switches automatic improvement off, so that it cannot undo this choice. Chats that are at work keep the agent they started with.', inputSchema: { type: 'object', properties: { profileId: { type: 'string' }, versionId: { type: 'string' } }, required: ['profileId', 'versionId'], additionalProperties: false } },
  ];
}
export async function callHarnessTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  let result: unknown;
  if (name === 'list_harness_targets') {
    z.object({}).strict().parse(args);
    const targets = await harnessTargetOptions();
    result = { targets, profiles: (await listSyncedHarnessProfiles()).map(profile => ({ id: profile.id,
      target: profile.target, policy: profile.policy, updatedAt: profile.updatedAt, activeVersionId: profile.activeVersionId })) };
  } else if (name === 'configure_harness') {
    const input = z.object({ target: HarnessTargetSchema, policy: HarnessPolicySchema, expectedUpdatedAt: z.unknown() }).strict().parse(args);
    const profile = await configureHarnessProfile(input.target, input.policy);
    startHarnessWorker(); result = { profileId: profile.id, updatedAt: profile.updatedAt, policy: profile.policy };
  } else if (name === 'activate_harness_version') {
    const input = z.object({ profileId: z.string().regex(/^[a-f0-9]{64}$/), versionId: z.string().regex(/^[a-f0-9]{64}$/), expectedUpdatedAt: z.unknown() }).strict().parse(args);
    const profile = await activateHarnessVersion(input.profileId, input.versionId);
    result = { profileId: profile.id, updatedAt: profile.updatedAt, activeVersionId: profile.activeVersionId, automatic: profile.policy.automatic };
  } else {
    const input = z.object({ profileId: z.string().regex(/^[a-f0-9]{64}$/), experimentId: z.uuid().optional() }).strict().parse(args);
    const profile = await syncHarnessProfile(input.profileId);
    if (!profile) throw new Error('There are no improvement settings with this ID.');
    const experiment = input.experimentId ? await getHarnessRun(input.experimentId) : undefined;
    if (experiment && experiment.profileId !== profile.id) throw new Error('This test belongs to another agent.');
    result = { ...profile,
      queue: await harnessQueueSummary(profile.id), experiment };
  }
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}
