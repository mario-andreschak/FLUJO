import React from 'react';
import { act, render, screen } from '@testing-library/react';
import type OpenAI from 'openai';
import { ToolCallTimeline } from '@/frontend/components/Chat/ChatMessages';
import { liveToolOutput } from '@/frontend/components/Chat/liveToolOutput';
import type { ToolCallPair } from '@/frontend/components/Chat/toolCallPairing';
import type { FlujoChatMessage } from '@/shared/types/chat';

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: () => <div data-testid="mcp-app-frame" />,
}));

function scriptPair(result?: string): ToolCallPair<FlujoChatMessage> {
  const toolCall: OpenAI.ChatCompletionMessageFunctionToolCall = {
    id: 'call-script',
    type: 'function',
    function: { name: 'run_tool_script', arguments: '{"code":"return 1"}' },
  };
  return result === undefined
    ? { toolCall }
    : { toolCall, result: { id: 'r', role: 'tool', tool_call_id: 'call-script', content: result, timestamp: 1 } as FlujoChatMessage };
}

describe('live output of a running tool call', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    act(() => { liveToolOutput.clear(); jest.runOnlyPendingTimers(); });
    jest.useRealTimers();
  });

  it('shows the newest lines under the folded tool while it runs, and hides them once the result is in', () => {
    const { rerender } = render(<ToolCallTimeline pairs={[scriptPair()]} messageId="assistant-1" />);
    expect(screen.queryByRole('status', { name: /Live output/ })).not.toBeInTheDocument();

    act(() => {
      liveToolOutput.record({ toolCallId: 'call-script', name: 'run_tool_script › bash.run', message: 'live-line-1\nlive-line-2\n' });
      jest.advanceTimersByTime(300);
    });

    expect(screen.getByRole('status', { name: 'Live output from run_tool_script › bash.run' })).toBeInTheDocument();
    expect(screen.getByText(/live-line-2/)).toBeInTheDocument();

    rerender(<ToolCallTimeline pairs={[scriptPair('{"ok":true}')]} messageId="assistant-1" />);
    expect(screen.queryByRole('status', { name: /Live output/ })).not.toBeInTheDocument();
  });
});
