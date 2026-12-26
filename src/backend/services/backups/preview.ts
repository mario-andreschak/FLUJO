import { listConversationIds } from '@/backend/execution/flow/conversationFiles';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import type { BackupPreview } from '@/shared/types/backup';
import { getCurrentWorkspace } from '@/utils/workspace';
import { chatIdsIn } from './leftToRestore';
import { openBackup, readJson } from './openBackup';
import { STORAGE_KEYS } from './layout';
import { RECORDS } from './records';

/** What is in a backup, where it comes from, and how much of it takes the place of what is here. */
export async function lookIntoBackup(input: ZipInput, selections: readonly string[]): Promise<BackupPreview> {
  const { members, metadata } = await openBackup(input);
  const text = (value: unknown) => typeof value === 'string' ? value : undefined;
  const parts: BackupPreview['parts'] = [];
  for (const selection of selections) {
    const here = new Set(Object.keys(await RECORDS[selection]?.read() ?? {}));
    const names: string[] = [];
    if (selection === 'chatHistory') {
      names.push(...chatIdsIn(members.keys()));
      for (const id of await listConversationIds()) here.add(id);
    } else for (const key of STORAGE_KEYS[selection] ?? []) {
      const member = members.get(`storage/${key}.json`);
      if (member) names.push(...await readJson(input, member).then(stored => RECORDS[selection]?.inBackup(stored, key) ?? [key], () => []));
    }
    if (names.length > 0) parts.push({ selection, inFile: names.length, replaced: names.filter(name => here.has(name)).length });
  }
  const from = text(metadata.workspace);
  return {
    madeAt: Date.parse(String(metadata.timestamp)) || undefined,
    from: from === undefined ? undefined : { name: from, title: text(metadata.workspaceTitle) },
    isOfAnother: from !== undefined && from !== getCurrentWorkspace(),
    parts,
  };
}
