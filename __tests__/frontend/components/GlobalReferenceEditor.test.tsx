import { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GlobalReferenceEditor, {
  GlobalReferenceEditorRef,
  deserializeReferenceValue,
  filterReferenceSuggestions,
  findAtCompletion,
  findGlobalCompletion,
  serializeReferenceValue,
  parseHitlistQuery,
} from '@/frontend/components/shared/GlobalReferenceEditor';
import { createPromptReferenceSuggestion } from '@/utils/shared/promptRefs';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { encodeNdjsonLine } from '@/shared/utils/ndjson';
import type { ReferenceFileMatches } from '@/shared/types/referenceSearch';

jest.mock('@/frontend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => [
  { id: 'first-flow-id', name: 'Annual report' },
  { id: 'flow-real-id', name: 'Monthly report' },
]) } }));
jest.mock('@/frontend/services/model', () => ({ modelService: { loadModels: jest.fn(async () => []) } }));
jest.mock('@/frontend/services/chat', () => ({ chatService: {
  listConversationPage: jest.fn(async () => ({ items: [] })), searchChats: jest.fn(async () => ({ hits: [] })),
} }));
jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: jest.fn(async () => []) } }));

/** The file search as it arrives: one JSON line per answer, waiting at every promise. */
function fileSearchAnswer(steps: Array<ReferenceFileMatches | Promise<void>>) {
  const lines = steps[Symbol.iterator]();
  return { ok: true, body: { getReader: () => ({
    releaseLock: () => undefined,
    read: async () => {
      let next = lines.next();
      while (!next.done && next.value instanceof Promise) {
        await next.value;
        next = lines.next();
      }
      return next.done ? { done: true } : { done: false, value: new TextEncoder().encode(encodeNdjsonLine(next.value)) };
    },
  }) } };
}

Element.prototype.scrollIntoView = () => undefined;

describe('GlobalReferenceEditor (#318)', () => {
  it('round-trips mixed and adjacent references as the original plain string', () => {
    const value = 'A ${tool:files__read}${global:API_KEY}\n${res:artifact} Z';
    expect(serializeReferenceValue(deserializeReferenceValue(value))).toBe(value);
  });

  it('finds an open global expression at the caret', () => {
    expect(findGlobalCompletion('before ${global:ap')).toEqual({
      query: 'ap',
      start: 7,
      end: 18,
    });
    expect(findGlobalCompletion('${global:closed}')).toBeNull();
    expect(findGlobalCompletion('${global:nested{')).toBeNull();
  });

  it('detects ordinary-text @ queries and filters grouped reference suggestions', () => {
    expect(findAtCompletion('before @rea')).toEqual({ query: 'rea', start: 7, end: 11 });
    expect(findAtCompletion('before @@repo')).toEqual({ query: '@repo', start: 7, end: 13 });
    expect(findAtCompletion('email@example.com')).toBeNull();
    expect(findAtCompletion('${global:@name')).toBeNull();
    expect(findAtCompletion('Read /rep')).toBeNull();
    expect(findAtCompletion('Read /rep', undefined, true)).toEqual({ query: 'rep', start: 5, end: 9 });
    expect(findAtCompletion('/', undefined, true)).toEqual({ query: '', start: 0, end: 1 });
    expect(findAtCompletion('yes/no', undefined, true)).toBeNull();
    expect(findAtCompletion('/etc/hosts', undefined, true)).toBeNull();

    const tool = createPromptReferenceSuggestion(
      { kind: 'tool', server: 'files', name: 'read' },
      'Read file',
    );
    const resource = createPromptReferenceSuggestion(
      { kind: 'resource', server: 'files', name: 'file:///readme.md' },
      'README',
    );
    const global = createPromptReferenceSuggestion(
      { kind: 'global', server: '', name: 'APP_URL' },
      'APP_URL',
    );

    expect(filterReferenceSuggestions([global, resource, tool, tool], 'read')).toEqual([
      tool,
      resource,
    ]);
  });

  it('renders a global expression as an accessible pill without rendering any variable value', () => {
    render(
      <GlobalReferenceEditor
        value="Use ${global:API_KEY}"
        onChange={jest.fn()}
        globalNames={['API_KEY']}
        ariaLabel="Test editor"
      />,
    );

    expect(screen.getByText('global:API_KEY')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove global:API_KEY' })).toBeInTheDocument();
    expect(screen.queryByText('super-secret-value')).not.toBeInTheDocument();
  });

  it('separates every current command from entity hitlists and preserves requested entity fields', () => {
    for (const kind of ['conversation', 'flow', 'flows', 'node', 'model', 'app', 'time', 'date', 'folder', 'file']) {
      for (const field of ['id', 'name', 'created', 'updated']) {
        expect(findAtCompletion(`Use @current.${kind}.${field}`)).toBeNull();
      }
    }
    expect(findAtCompletion('@current.')).toBeNull();
    expect(parseHitlistQuery('flow.id')).toEqual({ scope: 'flow', query: '', field: 'id' });
    expect(parseHitlistQuery('conversation.name:budget')).toEqual({ scope: 'conversation', query: 'budget', field: 'name' });
    expect(parseHitlistQuery('model.updated')).toEqual({ scope: 'model', query: '', field: 'updated' });
    expect(parseHitlistQuery('node.name')).toEqual({ scope: 'node', query: '', field: 'name' });
    expect(parseHitlistQuery('app.created')).toEqual({ scope: 'app', query: '', field: 'created' });
    expect(parseHitlistQuery('file:')).toEqual({ scope: 'file', query: '' });
    expect(parseHitlistQuery('folder:a')).toEqual({ scope: 'folder', query: 'a' });
    expect(parseHitlistQuery('changes')).toEqual({ scope: 'all', query: 'changes' });
    expect(parseHitlistQuery('flo')).toEqual({ scope: 'all', query: 'flo' });
    for (const [command, scope] of [['c', 'conversation'], ['f', 'flow'], ['m', 'model'], ['a', 'app']]) {
      expect(parseHitlistQuery(command)).toEqual({ scope: 'all', query: command });
      expect(parseHitlistQuery(`${command}:report`)).toEqual({ scope, query: 'report' });
    }
  });

  it('renders current commands as their exact command text without an invalid-reference warning', () => {
    render(<GlobalReferenceEditor value="@current.conversation.id @current.flow.name" onChange={jest.fn()}
      suggestions={[]} enhancedHitlist ariaLabel="Test editor" />);
    expect(screen.getByText('@current.conversation.id')).toBeInTheDocument();
    expect(screen.getByText('@current.flow.name')).toBeInTheDocument();
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('does not load entity hitlists while a current command is typed', async () => {
    const editorRef = createRef<GlobalReferenceEditorRef>();
    (flowService.loadFlows as jest.Mock).mockClear();
    render(<GlobalReferenceEditor ref={editorRef} value="" onChange={jest.fn()}
      enhancedHitlist ariaLabel="Test editor" />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => editorRef.current?.insertText('@current.'));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveTextContent('@current.'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(flowService.loadFlows).not.toHaveBeenCalled();
  });

  it('selects a named flow and retains the requested field instead of inserting the current flow', async () => {
    const editorRef = createRef<GlobalReferenceEditorRef>();
    const onChange = jest.fn();
    render(<GlobalReferenceEditor ref={editorRef} value="" onChange={onChange}
      suggestions={[]} enhancedHitlist ariaLabel="Test editor" />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => { for (const character of '@flow.name') editorRef.current?.insertText(character); });
    const choice = await screen.findByText('Monthly report');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    // Accessible activation dispatches click; it need not include mousedown.
    fireEvent.click(choice);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('@flows[flow-real-id].name'));
    expect(screen.getByText('@flow[Monthly report].name')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  });

  it('inserts the second flow through keyboard navigation', async () => {
    const editorRef = createRef<GlobalReferenceEditorRef>();
    const onChange = jest.fn();
    render(<GlobalReferenceEditor ref={editorRef} value="" onChange={onChange}
      enhancedHitlist ariaLabel="Test editor" />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => { for (const character of '@flow.updated') editorRef.current?.insertText(character); });
    await screen.findByText('Monthly report');
    const textbox = screen.getByRole('textbox');
    // jsdom does not implement the contentEditable property Slate checks.
    Object.defineProperty(textbox, 'isContentEditable', { value: true });
    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /Monthly report/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('@flows[flow-real-id].updated'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('offers the chats in which somebody said the words, and stops asking when the words change', async () => {
    const searchChats = jest.mocked(chatService.searchChats);
    const chat = { id: 'chat-7', title: 'Holidays', flowId: null, createdAt: 1, updatedAt: 1, needsYou: false };
    searchChats.mockResolvedValueOnce({ hits: [{ chat, hit: { chat: 'chat-7', messageId: 'm', role: 'user', at: 1, text: 'We saw a walrus.' } }] });
    const editor = createRef<GlobalReferenceEditorRef>();
    render(<GlobalReferenceEditor ref={editor} value="" onChange={jest.fn()} enhancedHitlist ariaLabel="Test editor" />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => { for (const character of '@conversation:walrus') editor.current?.insertText(character); });
    expect(await screen.findByText('Holidays')).toBeInTheDocument();
    expect(searchChats).toHaveBeenCalledWith({ q: 'walrus', limit: 50, signal: expect.any(AbortSignal) });
    const { signal } = searchChats.mock.calls[0][0];
    expect(signal!.aborted).toBe(false);
    act(() => { editor.current?.insertText('es'); });
    await waitFor(() => expect(signal!.aborted).toBe(true));
  });

  it('includes MCP servers alongside UI apps in the app picker', async () => {
    const editorRef = createRef<GlobalReferenceEditorRef>();
    const onChange = jest.fn();
    render(<GlobalReferenceEditor ref={editorRef} value="" onChange={onChange}
      suggestions={[{ kind: 'mention', server: 'bank', name: 'bank', label: 'Bank tools',
        category: 'mcpserver', value: '@app[bank]' }]}
      ariaLabel="Test editor" />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => { for (const character of '@app.name') editorRef.current?.insertText(character); });
    fireEvent.click(await screen.findByRole('option', { name: /Bank tools/ }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('@app[bank].name'));
  });

  it.each(['file', 'folder'])('keeps a selected remote %s readable and valid after search closes', async kind => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => fileSearchAnswer([{ items: [
      { path: '/workspace/report', name: 'report', isDirectory: kind === 'folder' },
    ], more: false, done: true }])) as unknown as typeof fetch;
    try {
      const editorRef = createRef<GlobalReferenceEditorRef>();
      const onChange = jest.fn();
      render(<GlobalReferenceEditor ref={editorRef} value="" onChange={onChange}
        suggestions={[]} enhancedHitlist ariaLabel="Test editor" />);
      fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
      act(() => { for (const character of `@${kind}.name:report`) editorRef.current?.insertText(character); });
      fireEvent.click(await screen.findByRole('option', { name: 'report /workspace/report' }));
      await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`@${kind}[%2Fworkspace%2Freport].name`));
      expect(screen.getByText(`@${kind}[report].name`)).toBeInTheDocument();
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('keeps the highlight on its file while better matches of a running search arrive', async () => {
    const originalFetch = global.fetch;
    const file = (name: string) => ({ path: `/workspace/${name}`, name, isDirectory: false });
    let goOn: () => void = () => undefined;
    global.fetch = jest.fn(async () => fileSearchAnswer([
      { items: [file('my-report'), file('old-report')], more: false, done: false },
      new Promise<void>(resolve => { goOn = resolve; }),
      { items: [file('report'), file('my-report'), file('old-report')], more: true, done: true },
    ])) as unknown as typeof fetch;
    try {
      const editorRef = createRef<GlobalReferenceEditorRef>();
      render(<GlobalReferenceEditor ref={editorRef} value="" onChange={jest.fn()}
        suggestions={[]} enhancedHitlist ariaLabel="Test editor" />);
      fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
      act(() => { for (const character of '@file:report') editorRef.current?.insertText(character); });
      await screen.findByRole('option', { name: /old-report/ });
      expect(screen.getByText('Searching…')).toBeInTheDocument();
      const textbox = screen.getByRole('textbox');
      Object.defineProperty(textbox, 'isContentEditable', { value: true });
      fireEvent.keyDown(textbox, { key: 'ArrowDown' });
      expect(screen.getByRole('option', { name: /old-report/ })).toHaveAttribute('aria-selected', 'true');
      await act(async () => goOn());
      await screen.findByRole('option', { name: /^report/ });
      expect(screen.getByRole('option', { name: /old-report/ })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('More files match. Type more letters to find them.')).toBeInTheDocument();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('can open the completion hitlist above the editor', async () => {
    const editorRef = createRef<GlobalReferenceEditorRef>();
    render(
      <GlobalReferenceEditor
        ref={editorRef}
        value=""
        onChange={jest.fn()}
        globalNames={['API_KEY']}
        ariaLabel="Test editor"
        hitlistPlacement="top"
      />,
    );

    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => editorRef.current?.insertText('@'));

    const hitlist = await waitFor(() => screen.getByRole('listbox'));
    expect(hitlist.parentElement).toHaveStyle({ bottom: '100%' });
    expect(hitlist.parentElement).not.toHaveStyle({ top: '100%' });
  });

  it('opens with a slash, offers what steps kept and tools first, and technical things only when asked for them', async () => {
    const editor = createRef<GlobalReferenceEditorRef>();
    const onChange = jest.fn();
    render(<GlobalReferenceEditor ref={editor} value="" onChange={onChange} enhancedHitlist opensWithSlash globalNames={['KEY']} ariaLabel="Test editor"
      suggestions={[
        createPromptReferenceSuggestion({ kind: 'tool', server: 'files', name: 'read' }, 'read', 'Files'),
        createPromptReferenceSuggestion({ kind: 'var', server: '', name: 'changes' }, 'changes', 'Saved by “Ask me”'),
      ]} />);
    fireEvent.mouseDown(document.querySelector('.global-reference-editor') as HTMLElement);
    act(() => editor.current?.insertText('/'));
    const names = () => screen.getAllByRole('option').map(option => option.textContent);
    await screen.findByRole('listbox');
    expect(names()).toEqual(['changesSaved by “Ask me”', 'readFiles', 'KEY', expect.stringContaining('Facts about the run')]);
    fireEvent.click(screen.getByRole('option', { name: /Facts about the run/ }));
    await screen.findByRole('option', { name: /Monthly report/ });
    expect(names().slice(0, 3)).toEqual(['changesSaved by “Ask me”', 'readFiles', 'KEY']);

    act(() => { for (const letter of 'chan') editor.current?.insertText(letter); });
    await waitFor(() => expect(names()).toEqual(['changesSaved by “Ask me”']));
    fireEvent.click(screen.getByRole('option', { name: /changes/ }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('${var:changes}'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  });
});
