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

/** The setup a new chat begins with: who answers, the apps and the level at least. */
export function requestedSetup(body: unknown): ChatSetup | undefined {
  const read = RequestedSetup.required({ answerer: true, apps: true, level: true }).safeParse(body);
  if (!read.success) return undefined;
  const { instructions, folder, options, ...rest } = read.data;
  return {
    ...rest,
    ...(instructions?.trim() ? { instructions } : {}),
    ...(folder ? { folder } : {}),
    ...(options ? { options } : {}),
  };
}

/**
 * What a request wants to change. It names the parts that change, and `null` takes one away; a whole setup (who
 * answers, apps and level) also takes away what it does not name. `undefined` when it says nothing that can be read.
 */
export function requestedSetupChange(body: unknown): ((now: ChatSetup) => ChatSetup) | undefined {
  const read = RequestedSetup.safeParse(body);
  if (!read.success || Object.keys(read.data).length === 0) return undefined;
  const { answerer, apps, level, ...rest } = read.data;
  const isWhole = answerer && apps && level;
  return now => {
    const { instructions, folder, options } = isWhole ? rest : { ...now, ...rest };
    return {
      answerer: answerer ?? now.answerer,
      apps: apps ?? now.apps,
      level: level ?? now.level,
      ...(instructions?.trim() ? { instructions } : {}),
      ...(folder ? { folder } : {}),
      ...(options ? { options } : {}),
    };
  };
}
