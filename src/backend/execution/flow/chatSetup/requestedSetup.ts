import { z } from 'zod';
import type { ChatSetup } from '@/shared/types/chatPage';

export const RequestedOptions = z.object({
  effort: z.string(),
  speed: z.string(),
  temperature: z.number(),
  maxTokens: z.number(),
  startAt: z.string(),
}).partial();

const RequestedSetup = z.object({
  answerer: z.object({
    kind: z.enum(['ai', 'agent', 'memory', 'choice']),
    id: z.string(),
    name: z.string().default(''),
    version: z.string().optional(),
  }),
  instructions: z.string().nullable(),
  apps: z.array(z.object({ server: z.string().min(1), tools: z.array(z.string()).optional() })),
  folder: z.object({ path: z.string().min(1), name: z.string().default(''), branch: z.string().optional() }).nullable(),
  level: z.enum(['ask', 'matters', 'never']),
  options: RequestedOptions.nullable(),
}).partial();

const WholeSetup = RequestedSetup.required({ answerer: true, apps: true, level: true });

const setupWith = ({ answerer, apps, level, instructions, folder, options }: z.infer<typeof WholeSetup>): ChatSetup => ({
  answerer,
  apps,
  level,
  ...(instructions?.trim() ? { instructions } : {}),
  ...(folder ? { folder } : {}),
  ...(options ? { options } : {}),
});

/** The setup a chat begins with. `undefined` when it does not say who answers, with which apps, and when a person is asked. */
export function requestedSetup(body: unknown): ChatSetup | undefined {
  const { data } = WholeSetup.safeParse(body);
  return data?.answerer.id ? setupWith(data) : undefined;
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
