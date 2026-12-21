/** @jest-environment jsdom */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ToolCallTimeline } from '@/frontend/components/Chat/ChatMessages';
import { resetMcpToolCatalogCacheForTests } from '@/frontend/components/Chat/ToolUseTree';
import type { ToolCallPair } from '@/frontend/components/Chat/toolCallPairing';
import { mcpService } from '@/frontend/services/mcp';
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

function pair(
  id: string,
  name: string,
  args: Record<string, unknown>,
  resultContent?: string,
  mcpDestination?: { serverName: string; toolName: string },
): ToolCallPair<FlujoChatMessage> {
  return {
    toolCall: {
      id,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    },
    ...(mcpDestination ? { mcpDestination } : {}),
    ...(resultContent === undefined
      ? {}
      : {
          result: {
            id: `res-${id}`,
            timestamp: 1,
            role: 'tool',
            tool_call_id: id,
            content: resultContent,
          },
        }),
  };
}

describe('ToolUseTree in chat bubbles (#1862)', () => {
  afterEach(() => {
    act(() => {
      resetMcpToolCatalogCacheForTests();
    });
    jest.restoreAllMocks();
  });

  it('shows singular "Agent used 1 Tool" and expands directly into Parameters and Result', () => {
    render(
      <ToolCallTimeline
        pairs={[
          pair('flow-1', 'mcp_list_flows_12ab', {}, '{"items":[{"name":"Daily Digest"}]}', {
            serverName: 'flujo',
            toolName: 'list_flows',
          }),
        ]}
        messageId="msg-single"
      />,
    );

    const summaryBtn = screen.getByRole('button', { name: /Agent used 1 Tool/i });
    expect(summaryBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Listed available Flows')).not.toBeInTheDocument();

    fireEvent.click(summaryBtn);
    expect(summaryBtn).toHaveAttribute('aria-expanded', 'true');

    const flowLine = screen.getByRole('button', { name: /Listed available Flows/i });
    expect(screen.queryByText(/Daily Digest/)).not.toBeInTheDocument();

    fireEvent.click(flowLine);
    expect(screen.getByText('Parameters')).toBeInTheDocument();
    expect(screen.getByText('Result')).toBeInTheDocument();
    expect(screen.getByText(/Daily Digest/)).toBeInTheDocument();
  });

  it('renders grouped tree lines and expands multi-call groups into individual Params/Result rows', () => {
    const pairs: ToolCallPair<FlujoChatMessage>[] = [
      ...Array.from({ length: 5 }, (_, i) =>
        pair(`r-${i}`, 'read_file', { path: `src/read-${i}.ts` }, `"read-body-${i}"`)),
      ...Array.from({ length: 3 }, (_, i) =>
        pair(`w-${i}`, 'call_mcp_tool', {
          server: 'filesystem',
          tool: 'write_file',
          args: { path: `src/wrote-${i}.ts`, content: `payload-${i}` },
        }, `{"written":"src/wrote-${i}.ts"}`)),
      pair('f-1', 'call_mcp_tool', { server: 'flujo', tool: 'list_flows', args: {} }, '{"flows":3}'),
    ];

    render(
      <ToolCallTimeline
        pairs={pairs}
        messageId="msg-grouped"
        toolCatalog={{ filesystem: [], flujo: [] }}
      />,
    );

    const summaryBtn = screen.getByRole('button', { name: /Agent used 9 Tools/i });
    fireEvent.click(summaryBtn);

    expect(screen.getByRole('button', { name: /Read 5 Files/i })).toBeInTheDocument();
    const wroteGroupBtn = screen.getByRole('button', { name: /Wrote 3 Files/i });
    expect(wroteGroupBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Listed available Flows/i })).toBeInTheDocument();

    // Expand "Wrote 3 Files" -> reveals 3 individual Params/Result lines
    fireEvent.click(wroteGroupBtn);
    const paramResultButtons = screen.getAllByRole('button', { name: /Params\/Result/i });
    expect(paramResultButtons).toHaveLength(3);
    expect(within(paramResultButtons[0]).getByText('src/wrote-0.ts')).toBeInTheDocument();
    expect(within(paramResultButtons[1]).getByText('src/wrote-1.ts')).toBeInTheDocument();
    expect(within(paramResultButtons[2]).getByText('src/wrote-2.ts')).toBeInTheDocument();

    // Expand first Params/Result -> shows payload-0, then switch to second -> shows payload-1
    fireEvent.click(paramResultButtons[0]);
    expect(screen.getByText(/payload-0/)).toBeInTheDocument();

    fireEvent.click(paramResultButtons[1]);
    expect(screen.queryByText(/payload-0/)).not.toBeInTheDocument();
    expect(screen.getByText(/payload-1/)).toBeInTheDocument();
  });

  it('resolves call_mcp_tool to real MCP server tool descriptions lazily when expanded', async () => {
    const listToolsSpy = jest.spyOn(mcpService, 'listServerTools').mockImplementation(async (serverName: string) => {
      if (serverName === 'notes-mcp') {
        return {
          tools: [
            {
              name: 'search_architecture_notes',
              description: 'Search architecture decision records by keyword or component.',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      }
      return { tools: [] };
    });

    render(
      <ToolCallTimeline
        pairs={[
          pair('m-1', 'call_mcp_tool', {
            server: 'notes-mcp',
            tool: 'search_architecture_notes',
            args: { query: 'tool bubbles' },
          }, '{"matches":2}'),
          pair('m-2', 'call_mcp_tool', {
            serverName: 'notes-mcp',
            toolName: 'search_architecture_notes',
            arguments: { query: 'pagination' },
          }, '{"matches":1}'),
        ]}
        messageId="msg-mcp-desc"
      />,
    );

    // Zero network requests while collapsed
    expect(listToolsSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Agent used 2 Tools/i }));

    await waitFor(() => expect(listToolsSpy).toHaveBeenCalledWith('notes-mcp'));
    expect(
      await screen.findByRole('button', {
        name: /Search architecture decision records by keyword or component/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(screen.getByText('notes-mcp')).toBeInTheDocument();
    expect(screen.queryByText(/call_mcp_tool/i)).not.toBeInTheDocument();
  });

  it('surfaces running status, awaiting-approval indicator, and failed counts even while collapsed', () => {
    const { rerender } = render(
      <ToolCallTimeline
        pairs={[
          pair('ok-1', 'read_file', { path: 'a.ts' }, '"ok"'),
          pair('err-1', 'read_file', { path: 'b.ts' }, '{"error":"Permission denied"}'),
          pair('run-1', 'write_file', { path: 'c.ts', content: 'x' }),
        ]}
        messageId="msg-badges"
      />,
    );

    const summaryBtn = screen.getByRole('button', { name: /Agent used 3 Tools/i });
    expect(within(summaryBtn).getByText(/Wrote 1 File/)).toBeInTheDocument();
    expect(within(summaryBtn).getByTestId('tool-tree-error-summary')).toHaveTextContent('1 failed');

    rerender(
      <ToolCallTimeline
        pairs={[
          pair('ok-1', 'read_file', { path: 'a.ts' }, '"ok"'),
          pair('run-1', 'write_file', { path: 'c.ts', content: 'x' }),
        ]}
        messageId="msg-badges"
        pendingApprovalToolCallIds={new Set(['run-1'])}
      />,
    );

    expect(
      within(screen.getByRole('button', { name: /Agent used 2 Tools/i })).getByText('Awaiting approval'),
    ).toBeInTheDocument();
  });
});
