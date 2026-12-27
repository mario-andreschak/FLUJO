import { NextResponse } from 'next/server';
import { ProjectGitError } from '@/backend/services/projects/projectGit';
import { WorkspaceMutationError } from '@/utils/workspace';
import { ChatSetupError } from './types';
import { refusalOf } from '@/shared/refusal';

/** The answer to a setup that cannot be. Every other error goes on to whoever handles it. */
export function refusedSetup(error: unknown): NextResponse {
  if (error instanceof ChatSetupError) {
    return NextResponse.json(refusalOf(error), { status: error.status });
  }
  if (error instanceof WorkspaceMutationError || error instanceof ProjectGitError) {
    return NextResponse.json(refusalOf(error), { status: 400 });
  }
  throw error;
}
