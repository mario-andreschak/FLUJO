import fs from 'node:fs';
import path from 'node:path';
import { CONVERSATION_FILE_FOLDERS } from '@/backend/execution/flow/conversationFiles';

/**
 * Issue #1352: each chat keeps records beside it (its line in the chat list, its project folder, its log ...).
 * A deletion that forgets one leaves a stale record behind, and bringing the chat back loses it. So only the
 * trash takes chat files away, and it knows every folder that keeps something by the id of a chat.
 */
const SOURCE_ROOT = path.join(process.cwd(), 'src');
const TRASH = path.join(SOURCE_ROOT, 'backend', 'execution', 'flow', 'conversationTrash.ts');
const KEPT_BY_CHAT_ID = [
  ...Object.keys(CONVERSATION_FILE_FOLDERS).map(folder => `CONVERSATION_FILE_FOLDERS.${folder}`),
  ...['chat-projects', 'a2a_chats', 'model-turns', 'run-resources'].map(folder => `'${folder}'`),
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('deleting a chat', () => {
  it('goes through the trash everywhere', () => {
    const offenders = sourceFiles(SOURCE_ROOT)
      .filter(file => /deleteCollectionItem\(\s*['"]conversations['"]/.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(process.cwd(), file));
    if (offenders.length > 0) {
      throw new Error('Delete chats with deleteConversations (src/backend/execution/flow/deleteConversations.ts). It stops them '
        + `and moves them to the trash with everything that belongs to them:\n${offenders.join('\n')}`);
    }
  });

  it('also takes the records kept beside it', () => {
    const source = fs.readFileSync(TRASH, 'utf8');
    expect(KEPT_BY_CHAT_ID.filter(folder => !source.includes(folder))).toEqual([]);
  });
});
