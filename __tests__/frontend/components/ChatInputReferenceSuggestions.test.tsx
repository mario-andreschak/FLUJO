import React from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: {}, globalEnvVars: {} }),
}));
jest.mock('@/utils/shared/promptRefs', () => {
  const actual = jest.requireActual('@/utils/shared/promptRefs');
  return { ...actual, createPromptReferenceSuggestion: jest.fn(actual.createPromptReferenceSuggestion) };
});
jest.mock('@/frontend/components/Chat/FlowNodePicker', () => ({ __esModule: true, default: () => null }));

import ChatInput from '@/frontend/components/Chat/ChatInput';
import { useProjects } from '@/frontend/hooks/useProjects';
import type { Flow } from '@/shared/types/flow';
import { createPromptReferenceSuggestion } from '@/utils/shared/promptRefs';

const node = (id: string, type: string, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const flow = {
  id: 'flow',
  name: 'Agent',
  nodes: [node('start', 'start'), node('step', 'process'), node('files', 'mcp', { boundServer: 'filesystem', enabledTools: [] })],
  edges: [
    { id: 'a', source: 'start', target: 'step', data: { edgeType: 'standard' } },
    { id: 'b', source: 'step', target: 'files', data: { edgeType: 'mcp' } },
  ],
} as unknown as Flow;

it('offers every tool of an app that has not said yet which ones it has', async () => {
  const priorFetch = global.fetch;
  global.fetch = jest.fn(async (url: string) => ({
    ok: true, status: 200, json: async () => url.includes('/tools') ? { tools: [{ name: 'read_file', inputSchema: { type: 'object' } }] } : { resources: [], resourceTemplates: [] },
  })) as unknown as typeof fetch;
  try {
    const silent = { ...flow, nodes: flow.nodes.map(item => item.id === 'files' ? { ...item, data: { ...item.data, properties: { boundServer: 'filesystem' } } } : item) } as Flow;
    render(<ChatInput onSendMessage={() => undefined} flow={silent} conversationId="silent" />);
    await waitFor(() => expect(createPromptReferenceSuggestion).toHaveBeenCalledWith({ kind: 'tool', server: 'filesystem', name: 'read_file' }, 'read_file', 'filesystem'));
  } finally {
    global.fetch = priorFetch;
  }
});

it('asks for the files of the open chat, again after switching chats or moving the chat to another project', async () => {
  const asked: string[] = [];
  const priorFetch = global.fetch;
  global.fetch = jest.fn(async (url: string) => {
    if (url.includes('/resources')) asked.push(url);
    return { ok: true, status: 200, json: async () => ({ tools: [], resources: [], resourceTemplates: [] }) };
  }) as unknown as typeof fetch;
  try {
    const { rerender } = render(<ChatInput onSendMessage={() => undefined} flow={flow} conversationId="shop" />);
    await waitFor(() => expect(asked).toEqual(['/api/mcp/servers/filesystem/resources?conversationId=shop']));
    for (const [chat, count] of [['blog', 2], ['shop', 3]] as const) {
      rerender(<ChatInput onSendMessage={() => undefined} flow={flow} conversationId={chat} />);
      await waitFor(() => expect(asked).toHaveLength(count));
      expect(asked.at(-1)).toBe(`/api/mcp/servers/filesystem/resources?conversationId=${chat}`);
    }
    const projectButton = renderHook(() => useProjects('shop'));
    await act(async () => { await projectButton.result.current.act('bindChat', { project: '/code/blog' }); });
    await waitFor(() => expect(asked).toHaveLength(4));
    expect(asked.at(-1)).toBe('/api/mcp/servers/filesystem/resources?conversationId=shop');
  } finally {
    global.fetch = priorFetch;
  }
});
