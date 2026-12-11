/**
 * Ultracode in the chat (#1706): "ultracode" in a typed message turns
 * workflows on for that message, `/ultracode on` for the chat; automation and
 * API input never count. Saved commands keep only safe names.
 */
const items = new Map<string, string>();
jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  return {
    ...actual,
    saveCollectionItem: jest.fn(async (collection: string, id: string, value: unknown) => { items.set(`${collection}/${id}`, JSON.stringify(value)); }),
    loadCollectionItem: jest.fn(async (collection: string, id: string, fallback: unknown) => {
      const hit = items.get(`${collection}/${id}`);
      return hit === undefined ? fallback : JSON.parse(hit);
    }),
    listCollectionItems: jest.fn(async (collection: string) => [...items.entries()].filter(([key]) => key.startsWith(`${collection}/`)).map(([, value]) => JSON.parse(value))),
    deleteCollectionItem: jest.fn(async (collection: string, id: string) => { items.delete(`${collection}/${id}`); }),
  };
});

import { installUltracodeTurn, typedUltracode } from '@/backend/execution/flow/ultracode/ultracodeTurn';
import { stepToolSetNames } from '@/backend/execution/flow/toolSets';
import { loadChatUltracode, setChatUltracodeMode } from '@/backend/services/ultracode/chatUltracode';
import { getWorkflowCommand, listWorkflowCommands, saveWorkflowCommand, deleteWorkflowCommand } from '@/backend/services/ultracode/workflowCommands';
import type { SharedState } from '@/backend/execution/flow/types';

beforeEach(() => items.clear());

describe('"ultracode" in a typed message', () => {
  it('counts only in a person\'s chat message', () => {
    const typed = { source: 'chat' as const, flujo: true, messages: [{ role: 'user' as const, content: 'ultracode: review the release' }] };
    expect(typedUltracode(typed, true)).toBe(true);
    expect(typedUltracode({ ...typed, messages: [{ role: 'user', content: 'Ultracode please' }] }, true)).toBe(true);
    expect(typedUltracode({ source: 'chat', flujo: true, prompt: 'use ultracode' }, true)).toBe(true);
    expect(typedUltracode(typed, false)).toBe(false);
    expect(typedUltracode({ ...typed, source: 'schedule' }, true)).toBe(false);
    expect(typedUltracode({ ...typed, flujo: false }, true)).toBe(false);
    expect(typedUltracode({ ...typed, messages: [{ role: 'user', content: 'ultracodes are not a word' }] }, true)).toBe(false);
    expect(typedUltracode({ ...typed, messages: [{ role: 'user', content: 'ultracode', goalTurn: { goalId: 'g', round: 1 } } as never] }, true)).toBe(false);
  });

  it('marks the turn and reads the chat setting at each run', async () => {
    const state = { conversationId: 'chat-1', messages: [] } as unknown as SharedState;
    await installUltracodeTurn(state, { source: 'chat', flujo: true, prompt: 'ultracode now' }, true);
    expect(state.ultracodeTurn).toBe(true);
    expect(state.ultracodeChat).toBeUndefined();
    await setChatUltracodeMode('chat-1', 'on');
    await installUltracodeTurn(state, { source: 'chat', flujo: true, prompt: 'plain' }, true);
    expect(state.ultracodeTurn).toBeUndefined();
    expect(state.ultracodeChat).toBe('on');
  });
});

describe('what a turn offers', () => {
  it('lets the chat setting and the typed word add workflows to a step', () => {
    expect(stepToolSetNames({}, { conversationId: 'c', ultracodeTurn: true })).toEqual(['ultracode:when-asked']);
    expect(stepToolSetNames({ ultracode: 'when-asked' }, { conversationId: 'c', ultracodeChat: 'on' })).toEqual(['ultracode:always']);
    expect(stepToolSetNames({ ultracode: 'always' }, { conversationId: 'c', ultracodeTurn: true })).toEqual(['ultracode:always']);
    expect(stepToolSetNames({}, { conversationId: 'c' })).toBeUndefined();
  });
});

describe('the chat record', () => {
  it('keeps the mode', async () => {
    expect(await loadChatUltracode('chat-2')).toBeNull();
    expect(await setChatUltracodeMode('chat-2', 'on')).toMatchObject({ mode: 'on' });
    expect(await loadChatUltracode('chat-2')).toMatchObject({ mode: 'on' });
    expect((await setChatUltracodeMode('chat-2', 'off')).mode).toBe('off');
  });
});

describe('workflows saved as commands', () => {
  const script = "export const meta = { name: 'Checks', description: 'Check things' };\nreturn await agent(args);";

  it('saves under a safe name and never over a chat command', async () => {
    expect(await saveWorkflowCommand({ name: '/Checks', script })).toMatchObject({ ok: true, command: { name: 'checks', description: 'Check things' } });
    expect(await saveWorkflowCommand({ name: 'goal', script })).toMatchObject({ ok: false, field: 'name' });
    expect(await saveWorkflowCommand({ name: 'no spaces', script })).toMatchObject({ ok: false, field: 'name' });
    expect(await saveWorkflowCommand({ name: 'broken', script: 'return 1;' })).toMatchObject({ ok: false, field: 'script' });
    expect((await getWorkflowCommand('checks'))?.script).toBe(script);
    expect((await listWorkflowCommands()).map((command) => command.name)).toEqual(['checks']);
    expect(await deleteWorkflowCommand('checks')).toBe(true);
    expect(await getWorkflowCommand('checks')).toBeNull();
  });
});
