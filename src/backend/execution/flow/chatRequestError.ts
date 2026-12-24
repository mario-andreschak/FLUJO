import { ProjectGitError } from '@/backend/services/projects/projectGit';
import { DiskFullError } from '@/backend/services/uploads';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { WorkspaceMutationError } from '@/utils/workspace';
import { ChatSetupError } from './chatSetup/types';

/** A request about a chat that cannot be carried out, with the words for the person. */
export class ChatRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ChatRequestError';
  }
}

export const isDiskFull = (error: unknown): boolean =>
  error instanceof DiskFullError || ['ENOSPC', 'EDQUOT'].includes(fileErrorCode(error) ?? '');

/** Carries out a request about a chat. What went wrong is told so that the page knows whether to ask again. */
export async function answerChatRequest(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChatRequestError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof ChatSetupError || error instanceof WorkspaceMutationError || error instanceof ProjectGitError) {
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    if (isDiskFull(error)) {
      return Response.json({ error: 'The disk of the computer FLUJO runs on is full. Nothing was saved.' }, { status: 507 });
    }
    throw error;
  }
}
