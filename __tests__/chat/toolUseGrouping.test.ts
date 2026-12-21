import type { ToolCallPair } from '@/frontend/components/Chat/toolCallPairing';
import {
  buildToolUseGroups,
  formatMcpToolDescription,
  resolveToolCall,
  type McpToolCatalog,
} from '@/frontend/components/Chat/toolUseGrouping';
import type { FlujoChatMessage } from '@/shared/types/chat';

function makePair(
  id: string,
  name: string,
  args: Record<string, unknown> | string,
  options?: {
    resultContent?: string;
    isErrorUi?: boolean;
    mcpDestination?: { serverName: string; toolName: string };
    uiTool?: { serverName: string; toolName?: string; toolArgs?: string; uri: string };
  },
): ToolCallPair<FlujoChatMessage> {
  const argumentsJson = typeof args === 'string' ? args : JSON.stringify(args);
  const hasResult = options?.resultContent !== undefined || options?.isErrorUi !== undefined || options?.uiTool !== undefined;
  return {
    toolCall: {
      id,
      type: 'function',
      function: { name, arguments: argumentsJson },
    },
    ...(options?.mcpDestination ? { mcpDestination: options.mcpDestination } : {}),
    ...(hasResult
      ? {
          result: {
            id: `res-${id}`,
            timestamp: 1,
            role: 'tool',
            tool_call_id: id,
            content: options?.resultContent ?? '{"ok":true}',
            ...(options?.isErrorUi || options?.uiTool
              ? {
                  ui: {
                    uri: options?.uiTool?.uri ?? 'ui://app/view',
                    serverName: options?.uiTool?.serverName ?? 'app',
                    ...(options?.uiTool?.toolName ? { toolName: options.uiTool.toolName } : {}),
                    ...(options?.uiTool?.toolArgs ? { toolArgs: options.uiTool.toolArgs } : {}),
                    ...(options?.isErrorUi ? { isError: true } : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

describe('toolUseGrouping (#1862)', () => {
  it('groups repeated file reads, file writes, and flow listings into human-readable summaries', () => {
    const pairs: ToolCallPair<FlujoChatMessage>[] = [
      ...Array.from({ length: 5 }, (_, idx) =>
        makePair(`read-${idx}`, 'mcp_read_file_1a2b3c', { path: `src/file-${idx}.ts` }, {
          resultContent: '"contents"',
          mcpDestination: { serverName: 'filesystem', toolName: 'read_file' },
        })),
      ...Array.from({ length: 3 }, (_, idx) =>
        makePair(`write-${idx}`, 'mcp_write_file_4d5e6f', { path: `src/out-${idx}.ts`, content: 'ok' }, {
          resultContent: '"written"',
          mcpDestination: { serverName: 'filesystem', toolName: 'write_file' },
        })),
      makePair('flows-1', 'mcp_list_flows_99aa11', {}, {
        resultContent: '{"items":[]}',
        mcpDestination: { serverName: 'flujo', toolName: 'list_flows' },
      }),
    ];

    const grouped = buildToolUseGroups(pairs, 'msg-1');
    expect(grouped.groups.map((g) => ({
      label: g.label,
      count: g.calls.length,
      embedded: g.countEmbeddedInLabel,
    }))).toEqual([
      { label: 'Read 5 Files', count: 5, embedded: true },
      { label: 'Wrote 3 Files', count: 3, embedded: true },
      { label: 'Listed available Flows', count: 1, embedded: false },
    ]);
    expect(grouped.groups[1].calls.map((c) => c.itemHint)).toEqual([
      'src/out-0.ts',
      'src/out-1.ts',
      'src/out-2.ts',
    ]);
  });

  it('unwraps call_mcp_tool across snake_case, camelCase, PascalCase, and nested forwarding without collapsing into "Called N MCP Tools"', () => {
    const catalog: McpToolCatalog = {
      github: [
        {
          name: 'list_pull_requests',
          description: 'List pull requests in a GitHub repository with state and branch filters. Returns PR metadata.',
        },
        {
          name: 'get_issue',
          description: 'Use this tool to fetch details and comments for one GitHub issue.',
        },
      ],
      notes: [
        {
          name: 'search_notes',
          description: 'Search architecture notes in registry.modelcontextprotocol.io docs. Supports tag filters.',
        },
      ],
    };

    const pairs: ToolCallPair<FlujoChatMessage>[] = [
      // Standard FLUJO call_mcp_tool ({ server, tool, args })
      ...Array.from({ length: 100 }, (_, idx) =>
        makePair(`gh-pr-${idx}`, 'mcp_call_mcp_tool_abc123', {
          server: 'github',
          tool: 'list_pull_requests',
          args: { repo: `org/repo-${idx}` },
        }, {
          resultContent: '[]',
          mcpDestination: { serverName: 'flujo', toolName: 'call_mcp_tool' },
        })),
      // camelCase ({ serverName, toolName, arguments })
      ...Array.from({ length: 50 }, (_, idx) =>
        makePair(`gh-issue-${idx}`, 'call_mcp_tool', {
          serverName: 'github',
          toolName: 'get_issue',
          arguments: { issue: idx + 1 },
        }, { resultContent: '{}' })),
      // Nested Antigravity ACP PascalCase -> FLUJO call_mcp_tool -> target server
      ...Array.from({ length: 30 }, (_, idx) =>
        makePair(`notes-${idx}`, 'call_mcp_tool', {
          ServerName: 'flujo',
          ToolName: 'call_mcp_tool',
          Arguments: {
            server_name: 'notes',
            tool_name: 'search_notes',
            params: { query: `topic-${idx}` },
          },
        }, { resultContent: '[]' })),
      // call_mcp_tool targeting built-in filesystem write_file
      ...Array.from({ length: 2 }, (_, idx) =>
        makePair(`fs-write-${idx}`, 'call_mcp_tool', {
          server: 'filesystem',
          tool: 'write_file',
          args: { path: `docs/note-${idx}.md`, content: 'hi' },
        }, { resultContent: '{"ok":true}' })),
    ];

    expect(pairs).toHaveLength(182);

    const grouped = buildToolUseGroups(pairs, 'msg-182', { catalog });
    expect(grouped.groups.map((g) => ({
      server: g.serverName,
      tool: g.toolName,
      label: g.label,
      count: g.calls.length,
    }))).toEqual([
      {
        server: 'github',
        tool: 'list_pull_requests',
        label: 'List pull requests in a GitHub repository with state and branch filters',
        count: 100,
      },
      {
        server: 'github',
        tool: 'get_issue',
        label: 'Fetch details and comments for one GitHub issue',
        count: 50,
      },
      {
        server: 'notes',
        tool: 'search_notes',
        label: 'Search architecture notes in registry.modelcontextprotocol.io docs',
        count: 30,
      },
      {
        server: 'filesystem',
        tool: 'write_file',
        label: 'Wrote 2 Files',
        count: 2,
      },
    ]);
  });

  it('unwraps deferred call_tool and streaming partial call_mcp_tool JSON safely', () => {
    const deferred = resolveToolCall(
      makePair('c1', 'call_tool', {
        name: 'github.create_issue',
        arguments: { title: 'Tidy tool bubbles' },
      }),
      0,
      'msg-stream',
    );
    expect(deferred.serverName).toBe('github');
    expect(deferred.toolName).toBe('create_issue');
    expect(deferred.viaWrapper).toBe(true);
    expect(deferred.itemHint).toBe('Tidy tool bubbles');

    const partialStream = resolveToolCall(
      makePair(
        'c2',
        'call_mcp_tool',
        '{"server":"filesystem","tool":"read_file","args":{"path":"src/Chat/ToolUseTree.tsx',
      ),
      1,
      'msg-stream',
    );
    expect(partialStream.serverName).toBe('filesystem');
    expect(partialStream.toolName).toBe('read_file');
    expect(partialStream.status).toBe('pending');
    expect(partialStream.itemHint).toBe('Chat/ToolUseTree.tsx');
  });

  it('merges direct and call_mcp_tool calls to the same tool while separating distinct servers', () => {
    const catalog: McpToolCatalog = {
      brave: [{ name: 'search', description: 'Search the web with Brave Search.' }],
    };
    const pairs = [
      makePair('r1', 'read_file', { path: 'a.ts' }, { resultContent: '"a"' }),
      makePair('r2', 'call_mcp_tool', { server: 'filesystem', tool: 'read_file', args: { path: 'b.ts' } }, { resultContent: '"b"' }),
      makePair('s1', 'call_mcp_tool', { server: 'filesystem', tool: 'search', args: { pattern: 'foo' } }, { resultContent: '[]' }),
      makePair('s2', 'call_mcp_tool', { server: 'brave', tool: 'search', args: { query: 'flujo mcp' } }, { resultContent: '[]' }),
    ];

    const grouped = buildToolUseGroups(pairs, 'msg-reconcile', { catalog });
    expect(grouped.groups.map((g) => ({
      server: g.serverName,
      label: g.label,
      count: g.calls.length,
    }))).toEqual([
      { server: 'filesystem', label: 'Read 2 Files', count: 2 },
      { server: 'filesystem', label: 'Searched Files', count: 1 },
      { server: 'brave', label: 'Search the web with Brave Search', count: 1 },
    ]);
  });

  it('aggregates pending, error, and awaiting-approval counts accurately', () => {
    const pairs = [
      makePair('ok-1', 'read_file', { path: 'ok.ts' }, { resultContent: '"ok"' }),
      makePair('err-1', 'read_file', { path: 'missing.ts' }, { resultContent: '{"error":"ENOENT","isError":true}' }),
      makePair('pend-1', 'write_file', { path: 'pending.ts', content: '1' }),
    ];
    const grouped = buildToolUseGroups(pairs, 'msg-status', {
      pendingApprovalToolCallIds: new Set(['pend-1']),
    });

    expect(grouped.pendingCount).toBe(1);
    expect(grouped.errorCount).toBe(1);
    expect(grouped.awaitingApprovalCount).toBe(1);
    expect(grouped.groups[0].status).toBe('error');
    expect(grouped.groups[0].errorCount).toBe(1);
    expect(grouped.groups[1].status).toBe('pending');
    expect(grouped.groups[1].awaitingApprovalCount).toBe(1);
  });

  it('formats MCP descriptions cleanly with title fallback when description is absent or huge', () => {
    expect(formatMcpToolDescription({
      name: 't1',
      title: 'Short Title',
      description: 'A'.repeat(200),
    })).toBe('Short Title');

    expect(formatMcpToolDescription({
      name: 't2',
      annotations: { title: 'Annotated Title' },
    })).toBe('Annotated Title');
  });
});
