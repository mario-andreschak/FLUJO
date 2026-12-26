import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import {
  PersonaDomainConflictError,
  PersonaDomainNotFoundError,
  PersonaRuntimeUnavailableError,
} from '@/backend/services/enduringAgents';
import { refusalOf } from '@/shared/refusal';

export function personaDomainErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof ZodError || error instanceof TypeError) {
    return NextResponse.json({ error: 'Invalid Persona domain request.' }, { status: 400 });
  }
  if (error instanceof PersonaDomainNotFoundError) {
    return NextResponse.json(refusalOf(error), { status: 404 });
  }
  if (error instanceof PersonaDomainConflictError) {
    return NextResponse.json({
      error: error.message,
      code: error.code,
      ...(error.details ? { details: error.details } : {}),
    }, { status: 409 });
  }
  if (error instanceof PersonaRuntimeUnavailableError) {
    return NextResponse.json(refusalOf(error), { status: 409 });
  }
  return null;
}
