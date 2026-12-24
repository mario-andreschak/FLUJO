import React from 'react';
import { render, waitFor } from '@testing-library/react';

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: {}, globalEnvVars: {} }),
}));
jest.mock('@/frontend/components/Chat/FlowNodePicker', () => ({ __esModule: true, default: () => null }));

import ChatInput from '@/frontend/components/Chat/ChatInput';
import type { Flow } from '@/shared/types/flow';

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

it('asks for the files of the open chat, again after switching chats', async () => {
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
  } finally {
    global.fetch = priorFetch;
  }
});
