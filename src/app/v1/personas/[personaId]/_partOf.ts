import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';

import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/[personaId]/_partOf');

/** How many of a list the page shows; its first look when it does not say. */
export const shownCount = z.coerce.number().int().min(0).default(50);

export interface PersonaRoute { params: Promise<{ personaId: string }> }

/** Answers a page that asks for a part of what one Persona has. */
export async function partOfPersona<Query>(
  request: NextRequest,
  { params }: PersonaRoute,
  schema: z.ZodType<Query>,
  read: (personaId: string, query: Query) => Promise<object | null>,
): Promise<Response> {
  const { personaId } = await params;
  try {
    const part = EnduringAgentIdSchema.safeParse(personaId).success
      ? await read(personaId, schema.parse(Object.fromEntries(request.nextUrl.searchParams))) : null;
    return part ? NextResponse.json(part) : NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  } catch (error) {
    if (error instanceof ZodError) return NextResponse.json({ error: 'Invalid query.', issues: error.issues }, { status: 400 });
    log.error(`Failed to read a part of Persona ${JSON.stringify(personaId)}`, error);
    return brokeOff(error, 'Failed to read Persona.');
  }
}
