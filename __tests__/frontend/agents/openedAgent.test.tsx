/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, renderHook, waitFor } from '@testing-library/react';
import { AgentDocument } from '@/frontend/components/Agents/page/agentDocument';
import { useOpenedAgent } from '@/frontend/components/Agents/page/useAgentDocument';
import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';

jest.mock('@/frontend/services/changes', () => ({
  keepUpToDate: (_topics: unknown, read: () => unknown) => { void read(); return () => undefined; },
}));

const agent = { id: 'helper', name: 'Helper', nodes: [], edges: [], updatedAt: 1 } as unknown as Flow;

async function openPage() {
  const page = renderHook(() => useOpenedAgent('helper'));
  await waitFor(() => expect(page.result.current[0]).toBeInstanceOf(AgentDocument));
  return { ...page, document: () => page.result.current[0] as AgentDocument, readAgain: () => act(async () => page.result.current[1]()) };
}

it('keeps the words and "Undo" of an agent that is opened again before the last save of its page has ended', async () => {
  let stored = agent;
  const saved: Array<() => void> = [];
  jest.spyOn(flowService, 'readFlow').mockImplementation(async () => stored);
  jest.spyOn(flowService, 'saveChanges').mockImplementation((_base, mine) => new Promise((resolve) => {
    saved.push(() => { stored = { ...mine, updatedAt: (stored.updatedAt ?? 0) + 1 }; resolve(stored); });
  }));
  const left = await openPage();
  const document = left.document();
  act(() => { document.change(before => ({ ...before, name: 'Helper of today' })); });
  left.unmount();
  const page = await openPage();
  expect(page.document()).toBe(document);
  await act(async () => saved[0]());
  await page.readAgain();
  expect(page.document()).toBe(document);
  expect(document.getState()).toMatchObject({ saving: 'saved', canUndo: true, agent: { name: 'Helper of today' } });
  page.unmount();
  await act(async () => undefined);
  const later = await openPage();
  expect(later.document()).not.toBe(document);
});
