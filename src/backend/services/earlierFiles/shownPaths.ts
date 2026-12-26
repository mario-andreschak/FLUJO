import path from 'node:path';
import { realFolderOf } from '@/backend/services/approvals/chatPlace';

/** Paths as a person reads them: from the folder of the chat on, and whole when a file lies somewhere else. */
export async function shownPaths(conversationId: string | undefined): Promise<(file: string) => string> {
  const folder = conversationId && await realFolderOf(conversationId);
  return (file) => {
    const rest = folder && path.relative(folder, file);
    return rest && !/^\.\.([\\/]|$)/.test(rest) && !path.isAbsolute(rest) ? rest.split(path.sep).join('/') : file;
  };
}
