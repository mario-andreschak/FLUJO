import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { AnnotatedHistory } from '@/frontend/components/Chat/DebuggerModelInput';
import { deriveModelInputView } from '@/backend/execution/flow/buildNodeContext';
import type { FlujoChatMessage } from '@/shared/types/chat';

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const long = `${'word '.repeat(4_000)}the end`;
const messages: FlujoChatMessage[] = [
  { id: 'long', role: 'user', content: long, timestamp: 1 },
  { id: 'short', role: 'assistant', content: 'Short answer', timestamp: 2 },
];
const view = deriveModelInputView({ threaded: messages, foldedView: messages, scopedView: messages, systemContent: null });

it('shows what the model read whole', () => {
  expect(view.wireMessages.map(({ content }) => content)).toEqual([long, 'Short answer']);
});

it('starts a long message of the history with its beginning and gets the rest from the chat', async () => {
  const fetcher = jest.fn(async () => answer(200, { messages: [messages[0]] }));
  global.fetch = fetcher as unknown as typeof fetch;
  render(<AnnotatedHistory provenance={view.provenance} conversationId="chat-1" />);
  expect(screen.getByText('Short answer')).toBeInTheDocument();
  expect(screen.queryByText(/the end$/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show the whole message' }));
  expect(await screen.findByText(/the end$/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show the whole message' })).not.toBeInTheDocument();
  expect(String((fetcher.mock.calls[0] as unknown[])[0])).toContain('/chat-1/messages?limit=1&around=long');
});

it('says when the rest is not in the chat any more, and can be asked again', async () => {
  global.fetch = jest.fn(async () => answer(404, { error: 'Message not found' })) as unknown as typeof fetch;
  render(<AnnotatedHistory provenance={view.provenance} conversationId="chat-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Show the whole message' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The rest of this message could not be read.');
  expect(screen.getByRole('button', { name: 'Show the whole message' })).toBeInTheDocument();
});

it('does not look in the chat for the system message, which is shown whole above', () => {
  const system: FlujoChatMessage = { id: 'system', role: 'system', content: long, timestamp: 0 };
  const { provenance } = deriveModelInputView({ threaded: [system], foldedView: [system], scopedView: [system], systemContent: long });
  render(<AnnotatedHistory provenance={provenance} conversationId="chat-1" />);
  expect(screen.getByText(/^word word.*…$/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show the whole message' })).not.toBeInTheDocument();
});
