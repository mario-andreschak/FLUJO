import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import {
  RoleAdminConflictError,
  RoleAdminNotFoundError,
} from '@/backend/services/enduringAgents';
import { refusalOf } from '@/shared/refusal';

export function roleAdminErrorResponse(
  error: unknown,
  invalidMessage = 'Invalid Role configuration.',
): NextResponse | null {
  if (error instanceof ZodError) {
    return NextResponse.json({ error: invalidMessage }, { status: 400 });
  }
  if (error instanceof RoleAdminNotFoundError) {
    return NextResponse.json(refusalOf(error), { status: 404 });
  }
  if (error instanceof RoleAdminConflictError) {
    return NextResponse.json({
      error: error.message,
      code: error.code,
    }, { status: 409 });
  }
  return null;
}
