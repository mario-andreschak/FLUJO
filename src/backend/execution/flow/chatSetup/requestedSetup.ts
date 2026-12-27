import { z } from 'zod';
import { APPROVAL_LEVELS } from '@/shared/types/approval';
import type { ChatSetup, OneAnswerer } from '@/shared/types/chatPage';

export const RequestedOptions = z.object({
  effort: z.string(),
  speed: z.string(),
  temperature: z.number(),
  maxTokens: z.number(),
  startAt: z.string(),
  alone: z.literal(true),
}).partial();

const Words = z.string().trim().min(1);

const RequestedMeeting = z.object({
  participants: z.array(z.object({
    id: Words,
    name: Words,
    flowId: Words.optional(),
    personaId: Words.optional(),
    modelId: Words.optional(),
    fleet: z.object({ machineId: Words, machineName: Words.optional(), target: Words, targetKind: z.enum(['agent', 'model']) }).optional(),
    a2a: z.object({ peerId: Words, peerName: Words.optional(), skillId: Words.optional() }).optional(),
    behaviorSlotKey: Words.optional(),
    behaviorName: Words.optional(),
    conversationId: Words.optional(),
  })).min(1),
  moderatorParticipantId: Words.optional(),
  policy: z.object({
    maxRounds: z.number().int().min(1),
    concurrencyLimit: z.number().int().min(1),
    errorStrategy: z.enum(['collect-all', 'fail-fast']),
    moderatorMode: z.enum(['none', 'bookends', 'facilitated']),
    finishThreshold: z.enum(['majority', 'unanimous']),
    allSilentBehavior: z.enum(['finish', 'continue']),
    controlsMode: z.enum(['full', 'none']),
    ultracode: z.enum(['off', 'on']),
  }).partial().optional(),
  parentMeetingId: Words.optional(),
});

const RequestedSetup = z.object({
  answerer: z.object({
    kind: z.enum(['ai', 'agent', 'memory', 'choice', 'meeting']),
    id: z.string(),
    name: z.string().default(''),
    version: z.string().optional(),
  }),
  instructions: z.string().nullable(),
  apps: z.array(z.object({ server: z.string().min(1), tools: z.array(z.string()).optional() })),
  folder: z.object({ path: z.string().min(1), name: z.string().default(''), branch: z.string().optional() }).nullable(),
  level: z.enum(APPROVAL_LEVELS),
  options: RequestedOptions.nullable(),
  meeting: RequestedMeeting,
  isTry: z.literal(true),
}).partial();

/** The part of a setup an automation keeps for whoever does its work. */
export const isGiven = (value: unknown): boolean =>
  RequestedSetup.pick({ instructions: true, apps: true, options: true }).strict().safeParse(value).success;

const WholeSetup = RequestedSetup.required({ answerer: true, apps: true, level: true });

const setupWith = ({ answerer, apps, level, instructions, folder, options, meeting, isTry }: z.infer<typeof WholeSetup>): ChatSetup => ({
  answerer,
  apps,
  level,
  ...(instructions?.trim() ? { instructions } : {}),
  ...(folder ? { folder } : {}),
  ...(options ? { options } : {}),
  ...(meeting && answerer.kind === 'meeting' ? { meeting } : {}),
  ...(isTry ? { isTry } : {}),
});

/** The setup a chat begins with. `undefined` when it does not say who answers, with which apps, and when a person is asked. */
export function requestedSetup(body: unknown): ChatSetup | undefined {
  const { data } = WholeSetup.safeParse(body);
  return data?.answerer.id && (data.answerer.kind !== 'meeting' || data.meeting) ? setupWith(data) : undefined;
}

/**
 * What a request wants to change. It names the parts that change, and `null` takes one away; a whole setup (who
 * answers, apps and level) also takes away what it does not name. `undefined` when it says nothing that can be read.
 */
export function requestedSetupChange(body: unknown): ((now: ChatSetup) => ChatSetup) | undefined {
  const read = RequestedSetup.safeParse(body);
  if (!read.success || Object.keys(read.data).length === 0) return undefined;
  const whole = WholeSetup.safeParse(read.data);
  return now => setupWith(whole.data ?? { ...now, ...read.data });
}

/** Who should answer in a new chat and where it should work, as far as somebody chose it. `undefined` when it cannot be read. */
export function requestedChoices(body: unknown): { answerer?: OneAnswerer; folder?: string | null } | undefined {
  const { data } = RequestedSetup.pick({ answerer: true, folder: true }).safeParse(body);
  if (!data) return undefined;
  const { answerer, folder } = data;
  return { ...(answerer?.id && answerer.kind !== 'meeting' ? { answerer: { ...answerer, kind: answerer.kind } } : {}), ...(folder === undefined ? {} : { folder: folder?.path ?? null }) };
}
