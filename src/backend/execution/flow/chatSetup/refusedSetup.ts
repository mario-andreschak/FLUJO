import { NextResponse } from 'next/server';
import { ProjectGitError } from '@/backend/services/projects/projectGit';
import { WorkspaceMutationError } from '@/utils/workspace';
import { ChatSetupError } from './types';

/** The answer to a setup that cannot be. Every other error goes on to whoever handles it. */
export function refusedSetup(error: unknown): NextResponse {
  if (error instanceof ChatSetupError) {
    return NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
  }
  if (error instanceof WorkspaceMutationError || error instanceof ProjectGitError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
  }
  throw error;
}
