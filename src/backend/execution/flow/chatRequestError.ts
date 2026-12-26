import { isDiskFull } from '@/utils/transientFileRetry';
import { refusedSetup } from './chatSetup/refusedSetup';

/** A request about a chat that cannot be carried out, with the words for the person. */
export class ChatRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ChatRequestError';
  }
}

/** The chat a link leads to lies in another workspace, which this person may open. */
export class ChatInOtherWorkspaceError extends ChatRequestError {
  constructor(readonly workspace: string) {
    super(404, 'This chat is in another workspace.');
    this.name = 'ChatInOtherWorkspaceError';
  }
}

/** Two FLUJO with the same data folder never work on the same chat. */
export class ChatWorksElsewhereError extends ChatRequestError {
  constructor() {
    super(409, 'Another FLUJO that uses the same data works on this chat right now. Write or answer there, or close it and try again here.');
    this.name = 'ChatWorksElsewhereError';
  }
}

/** Carries out a request about a chat. What went wrong is told so that the page knows whether to ask again. */
export async function answerChatRequest(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ChatRequestError) {
      const { message, status } = error;
      const more = error instanceof ChatInOtherWorkspaceError ? { workspace: error.workspace } : {};
      return Response.json({ error: message, ...more }, { status });
    }
    if (isDiskFull(error)) {
      return Response.json({ error: 'The disk of the computer FLUJO runs on is full. Nothing was saved.' }, { status: 507 });
    }
    return refusedSetup(error);
  }
}
