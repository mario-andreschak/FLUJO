import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import type { ConversationMarks, ConversationMarksPatch } from '@/shared/types/conversationSummary';
import { runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { touchConversationIndex } from './conversationIndex';

interface MarksFile {
  version: 1;
  person: string;
  legacyPinsImported: boolean;
  marks: Record<string, ConversationMarks>;
}

const runtime = globalThis as typeof globalThis & {
  __flujoConversationMarks?: Map<string, Promise<MarksFile>>;
};

function marksCache(): Map<string, Promise<MarksFile>> {
  return runtime.__flujoConversationMarks ??= new Map();
}

function personKey(person?: string): string {
  return person ?? currentAccountPrincipal()?.userId ?? 'workspace-owner';
}

function personFile(person: string): string {
  const name = crypto.createHash('sha256').update(person).digest('hex');
  return path.join(getWorkspaceDataDir(), 'db', 'conversation-marks', `${name}.json`);
}

function cacheKey(person: string): string {
  return workspaceCacheKey('conversation-marks', person);
}

async function loadMarksFile(person: string): Promise<MarksFile> {
  const key = cacheKey(person);
  let pending = marksCache().get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(personFile(person), 'utf8')) as Partial<MarksFile>;
        if (
          parsed.version === 1
          && parsed.person === person
          && parsed.marks
          && typeof parsed.marks === 'object'
        ) {
          return {
            version: 1,
            person,
            legacyPinsImported: parsed.legacyPinsImported === true,
            marks: parsed.marks,
          };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      return { version: 1, person, legacyPinsImported: false, marks: {} };
    })();
    marksCache().set(key, pending);
  }
  return pending;
}

async function saveMarksFile(file: MarksFile): Promise<void> {
  await runInWriteChain(cacheKey(file.person), () =>
    writeFileAtomic(personFile(file.person), JSON.stringify(file)));
}

export function isConversationMarksPatch(value: unknown): value is ConversationMarksPatch {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).every(([key, item]) => {
    if (key === 'pinned') return typeof item === 'boolean' || item === null;
    if (!['archivedAt', 'snoozedUntil', 'seenAt'].includes(key)) return false;
    return item === null || (typeof item === 'number' && Number.isFinite(item) && item >= 0);
  });
}

function applyPatch(current: ConversationMarks, patch: ConversationMarksPatch): ConversationMarks {
  const next = { ...current };
  for (const key of ['pinned', 'archivedAt', 'snoozedUntil', 'seenAt'] as const) {
    const value = patch[key];
    if (value === null || value === undefined || (key === 'pinned' && value === false)) {
      delete next[key];
    } else {
      Object.assign(next, { [key]: value });
    }
  }
  return next;
}

export async function loadConversationMarks(
  person?: string,
): Promise<Record<string, ConversationMarks>> {
  return (await loadMarksFile(personKey(person))).marks;
}

export async function patchConversationMarks(
  id: string,
  patch: ConversationMarksPatch,
  person?: string,
): Promise<ConversationMarks> {
  const key = personKey(person);
  const file = await loadMarksFile(key);
  const next = applyPatch(file.marks[id] ?? {}, patch);
  if (Object.keys(next).length === 0) delete file.marks[id];
  else file.marks[id] = next;
  await saveMarksFile(file);
  await touchConversationIndex(id);
  return next;
}

export async function patchConversationMarksBatch(
  updates: Array<{ id: string; marks: ConversationMarksPatch }>,
  legacyPinnedIds: string[] | undefined,
  person?: string,
): Promise<Record<string, ConversationMarks>> {
  const key = personKey(person);
  const file = await loadMarksFile(key);
  if (!file.legacyPinsImported && legacyPinnedIds) {
    for (const id of legacyPinnedIds) {
      file.marks[id] = { ...file.marks[id], pinned: true };
    }
    file.legacyPinsImported = true;
  }
  for (const update of updates) {
    const next = applyPatch(file.marks[update.id] ?? {}, update.marks);
    if (Object.keys(next).length === 0) delete file.marks[update.id];
    else file.marks[update.id] = next;
  }
  await saveMarksFile(file);
  await Promise.all([...new Set([
    ...updates.map(update => update.id),
    ...(legacyPinnedIds ?? []),
  ])].map(id => touchConversationIndex(id)));
  return file.marks;
}

export function resetConversationMarksForTests(): void {
  marksCache().clear();
}
