import { createLogger } from '@/utils/logger';
import {
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';
import type { WorkflowMeta } from '@/shared/types/workflow';
import { parseWorkflowScript } from '@/backend/execution/flow/ultracode/workflowScript';

/**
 * Workflows saved as chat commands (#1706): "Save as command" on a workflow
 * card keeps its script under a name, and `/name rest of the message` runs it
 * in any chat of the workspace with the rest of the message as `args`.
 */

const log = createLogger('backend/services/ultracode/workflowCommands');
const COLLECTION = 'workflow-commands';
export const WORKFLOW_COMMAND_NAME = /^[a-z][a-z0-9-]{1,39}$/;
/** Names the chat's own commands use; a saved workflow never hides one. */
export const RESERVED_COMMAND_NAMES: ReadonlySet<string> = new Set(['goal', 'compact', 'new', 'fork', 'context', 'status', 'help', 'ultracode', 'workflows']);

export interface WorkflowCommand {
  name: string;
  description?: string;
  script: string;
  meta: WorkflowMeta;
  createdAt: number;
  updatedAt: number;
}

export type SaveWorkflowCommandResult = { ok: true; command: WorkflowCommand } | { ok: false; error: string; field?: 'name' | 'script' };

export function normalizeCommandName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/^\/+/, '').toLowerCase() : '';
}

export async function saveWorkflowCommand(input: { name: unknown; script: unknown; description?: unknown }): Promise<SaveWorkflowCommandResult> {
  const name = normalizeCommandName(input.name);
  if (!WORKFLOW_COMMAND_NAME.test(name)) {
    return { ok: false, field: 'name', error: 'Use 2 to 40 small letters, digits or dashes, starting with a letter.' };
  }
  if (RESERVED_COMMAND_NAMES.has(name)) return { ok: false, field: 'name', error: `/${name} is one of the chat's own commands. Pick another name.` };
  const parsed = parseWorkflowScript(input.script);
  if (!parsed.ok) return { ok: false, field: 'script', error: parsed.error };
  return runInWriteChain(`workflow-command:${name}`, async () => {
    const existing = await loadCollectionItem<WorkflowCommand | null>(COLLECTION, name, null);
    const now = Date.now();
    const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, 300) : parsed.meta.description;
    const command: WorkflowCommand = {
      name,
      ...(description ? { description } : {}),
      script: input.script as string,
      meta: parsed.meta,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await saveCollectionItem(COLLECTION, name, command);
    return { ok: true, command };
  });
}

export async function getWorkflowCommand(raw: unknown): Promise<WorkflowCommand | null> {
  const name = normalizeCommandName(raw);
  if (!WORKFLOW_COMMAND_NAME.test(name)) return null;
  try {
    return await loadCollectionItem<WorkflowCommand | null>(COLLECTION, name, null);
  } catch (error) {
    log.warn('Could not read a saved workflow command', { name, error });
    return null;
  }
}

export async function listWorkflowCommands(): Promise<WorkflowCommand[]> {
  try {
    return (await listCollectionItems<WorkflowCommand>(COLLECTION))
      .filter((command) => command && WORKFLOW_COMMAND_NAME.test(command.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    log.warn('Could not list saved workflow commands', error);
    return [];
  }
}

export async function deleteWorkflowCommand(raw: unknown): Promise<boolean> {
  const name = normalizeCommandName(raw);
  if (!WORKFLOW_COMMAND_NAME.test(name)) return false;
  await deleteCollectionItem(COLLECTION, name);
  return true;
}
