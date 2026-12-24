import type { ChecklistItem } from './types';

const states: Record<string, ChecklistItem['state']> = {
  in_progress: 'now', done: 'done', completed: 'done', cancelled: 'left-out',
};

/** The to-do list in the call of FLUJO's own tool, of Claude's and of Codex's. */
export function checklistOf(args: string | undefined): ChecklistItem[] {
  try {
    const { items, todos, plan } = JSON.parse(args ?? '') as Record<string, unknown>;
    const list = [items, todos, plan].find(Array.isArray) as Array<Record<string, unknown>> | undefined;
    return (list ?? []).flatMap(({ content, step, status }) => {
      const text = content ?? step;
      return typeof text === 'string' && text.trim()
        ? [{ text: text.trim(), state: states[String(status)] ?? 'open' }]
        : [];
    });
  } catch {
    return [];
  }
}
