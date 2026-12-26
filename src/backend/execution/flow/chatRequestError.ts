import { DiskFullError } from '@/backend/services/uploads';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { refusedSetup } from './chatSetup/refusedSetup';
import { RefusedError, refusalOf, type ProblemCode, type ProblemValues } from '@/shared/refusal';

/** A request about a chat that cannot be carried out, with the words for the person. */
export class ChatRequestError extends RefusedError {
  constructor(status: number, message: string, code?: ProblemCode, values?: ProblemValues) {
    super(message, status, code, values);
  }
}

/** Two FLUJO with the same data folder never work on the same chat. */
export class ChatWorksElsewhereError extends ChatRequestError {
  constructor() {
    super(409, 'Another FLUJO that uses the same data works on this chat right now. Write to it there, or close it and try again here.', 'chat-works-elsewhere');
  }
}

export const isDiskFull = (error: unknown): boolean =>
  error instanceof DiskFullError || ['ENOSPC', 'EDQUOT'].includes(fileErrorCode(error) ?? '');

/** Carries out a request about a chat. What went wrong is told so that the page knows whether to ask again. */
export async function answerChatRequest(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChatRequestError) return Response.json(refusalOf(error), { status: error.status });
    if (isDiskFull(error)) {
      return Response.json({ error: 'The disk of the computer FLUJO runs on is full. Nothing was saved.' }, { status: 507 });
    }
    return refusedSetup(error);
  }
}
