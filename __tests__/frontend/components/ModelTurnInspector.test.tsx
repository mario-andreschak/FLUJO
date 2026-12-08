import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ModelTurnInspector, { invocationView } from '@/frontend/components/Chat/ModelTurnInspector';
import type { ModelTurnSnapshot } from '@/shared/types/modelTurn';
import { claudeModelTurn, claudeToolText } from '../../fixtures/claudeModelTurn';

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: () => null,
}));

function codexSnapshot(): ModelTurnSnapshot {
  return {
    version: 1,
    entry: {
      id: 'dispatch-1',
      conversationId: 'conversation-1',
      node: { nodeId: 'node-1', nodeName: 'Research' },
      modelId: 'model-1',
      modelName: 'Codex',
      adapter: 'codex-cli',
      operation: 'thread.runStreamed',
      timestamp: 1,
      outcome: 'completed',
      attempt: 1,
      canonicalMessageCount: 0,
      wireMessageCount: 0,
      mediaCount: 0,
      archiveVersion: 1,
    },
    canonicalMessages: [],
    genericWire: [],
    sdkRequest: {
      input: 'Inspect the code',
      options: { signal: '[AbortSignal]' },
      // Historical archives carried this diagnostic beside the real call args.
      thread: { resumed: true, id: 'thread-1', options: { model: 'gpt-5' } },
    },
    media: [],
  };
}

describe('ModelTurnInspector request detail', () => {
  it('maps an archive to only the arguments accepted by the adapter call', () => {
    const invocation = invocationView(codexSnapshot());
    expect(invocation.callee).toBe('thread.runStreamed');
    expect(invocation.parameters.map(parameter => parameter.name)).toEqual(['input', 'options']);
    expect(invocation.parameters).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'thread' }),
    ]));
  });

  it('renders a TypeScript call whose parameters reveal their captured values', () => {
    render(
      <ModelTurnInspector
        snapshot={codexSnapshot()}
        conversationId="conversation-1"
        tab="request"
        onTabChange={() => undefined}
      />,
    );

    expect(screen.getByTestId('request-code-canvas')).toHaveTextContent(
      'const response = await thread.runStreamed(input, options);',
    );
    expect(screen.getByTestId('request-parameter-value')).toHaveTextContent('Inspect the code');

    fireEvent.click(screen.getByRole('button', { name: 'Inspect options' }));
    expect(screen.getByTestId('request-parameter-value')).toHaveTextContent('[AbortSignal]');
    expect(screen.getByTestId('request-code-canvas')).not.toHaveTextContent('thread-1');
  });

  it('pages complete request text and resets the text page when selecting another parameter', () => {
    const snapshot = codexSnapshot();
    const input = 'FIRST-' + 'x'.repeat(128 * 1024) + '-COMPLETE-END';
    (snapshot.sdkRequest as Record<string, unknown>).input = input;
    render(<ModelTurnInspector snapshot={snapshot} conversationId="conversation-1" tab="request" onTabChange={() => undefined} />);
    expect(screen.getByTestId('request-parameter-value').textContent?.length).toBe(64 * 1024);
    fireEvent.click(screen.getByRole('button', { name: 'Next text page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next text page' }));
    expect(screen.getByTestId('request-parameter-value')).toHaveTextContent('COMPLETE-END');
    fireEvent.click(screen.getByRole('button', { name: 'Inspect options' }));
    expect(screen.getByTestId('request-parameter-value')).toHaveTextContent('[AbortSignal]');
    fireEvent.click(screen.getByRole('button', { name: 'Inspect input' }));
    expect(screen.getByTestId('request-parameter-value').textContent).toBe(input.slice(0, 64 * 1024));
    expect((snapshot.sdkRequest as Record<string, unknown>).input).toBe(input);
  });

  it('shows canonical messages as chat bubbles without changing the stored history', () => {
    const snapshot = codexSnapshot();
    snapshot.canonicalMessages = Array.from({ length: 33 }, (_, index) => ({
      id: `message-${index}`, role: 'user' as const, timestamp: index, content: `complete-history-${index}`,
    }));
    const { rerender } = render(<ModelTurnInspector snapshot={snapshot} conversationId="conversation-1" tab="canonical" onTabChange={() => undefined} />);
    expect(screen.getByTestId('model-turn-canonical-bubbles')).toHaveTextContent('complete-history-32');
    expect(screen.queryByText(/"role":/)).not.toBeInTheDocument();
    expect(snapshot.canonicalMessages).toHaveLength(33);
    rerender(<ModelTurnInspector snapshot={{ ...snapshot, entry: { ...snapshot.entry, outcome: 'error' } }} conversationId="conversation-1" tab="canonical" onTabChange={() => undefined} />);
    expect(screen.getByText('error')).toBeInTheDocument();
  });

  it('shows an old Claude turn in Wire View as chat bubbles without extra backslashes', () => {
    render(<ModelTurnInspector snapshot={claudeModelTurn as ModelTurnSnapshot} conversationId="conversation-claude" tab="wire" onTabChange={() => undefined} />);

    const bubbles = screen.getByTestId('model-turn-wire-bubbles');
    expect(bubbles).toHaveTextContent('Please read "C:\\Users\\me\\notes.txt"');
    expect(bubbles).toHaveTextContent('Read "notes.txt" from C:\\Users\\me');
    expect(bubbles.textContent).not.toContain('\\\\');
    expect(bubbles.textContent).not.toContain('\\"');
    expect(bubbles).not.toHaveTextContent('Invalid date');
    expect(screen.queryByText(/"role":/)).not.toBeInTheDocument();

    // The tool replied with a JSON document; it must appear exactly as the tool wrote it.
    fireEvent.click(screen.getByText('read_file'));
    const shown = bubbles.textContent ?? '';
    for (const line of claudeToolText.split('\n')) expect(shown).toContain(line.trim());
    expect(shown).not.toContain(JSON.stringify(claudeToolText).slice(1, 40));
    expect(shown).not.toContain('\\\\\\\\');
  });

  it('keeps the annotated full history that marks messages not sent to the model', () => {
    const snapshot = {
      ...claudeModelTurn,
      provenance: [{ id: 'old', role: 'user', status: 'folded', preview: 'an older question' }],
    } as ModelTurnSnapshot;
    render(<ModelTurnInspector snapshot={snapshot} conversationId="conversation-claude" tab="wire" onTabChange={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'Full history (annotated)' }));
    expect(screen.getByTestId('model-turn-wire-bubbles')).toHaveTextContent('an older question');
  });
});
