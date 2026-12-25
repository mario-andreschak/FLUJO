/** A page shows what its address says at once, also while Next has not followed it yet. */
import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { useUsageAddress, USAGE_PAGE } from '@/frontend/components/usage/useUsageAddress';
import { letTheBrowserMeasure } from '../../helpers/browserParts';
import { stubMatchMedia } from '../../helpers/scrollStub';
import { showPart } from '../chat/setup/setupPage';
import { StandInServer } from '../chat/standInServer';
import { openAgent, serve } from '../components/AgentWithMemory/agentPageHarness';
import { completeWindow } from '../components/chatBox/boxWindow';

const asNextKnowsIt = new URLSearchParams();
jest.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/', useSearchParams: () => asNextKnowsIt }));
// These ship ESM, which Jest cannot load.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

it('opens, exchanges and closes with the click', async () => {
  window.history.replaceState(null, '', '/models');
  const { result } = renderHook(() => usePageAddress('/models'));
  act(() => result.current.open({ edit: 'claude' }));
  expect(result.current.params.get('edit')).toBe('claude');
  act(() => result.current.exchange({ edit: 'gpt' }));
  expect(result.current.params.get('edit')).toBe('gpt');
  await act(async () => {
    const isBack = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
    result.current.close({ edit: null });
    await isBack;
  });
  expect(result.current.params.get('edit')).toBeNull();
});

it('filters the usage with the click', () => {
  window.history.replaceState(null, '', USAGE_PAGE);
  const { result } = renderHook(() => useUsageAddress(USAGE_PAGE));
  act(() => result.current.change({ by: 'agents' }));
  expect(result.current.params.get('by')).toBe('agents');
});

it('shows another part of an agent with the click', async () => {
  serve();
  await openAgent();
  fireEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
  expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');
  expect(await screen.findByText('No tasks yet')).toBeInTheDocument();
});

it('opens a chat with the click, so what is written then belongs to it', async () => {
  completeWindow();
  letTheBrowserMeasure();
  const restoreWidth = stubMatchMedia(query => query.includes('min-width'));
  window.history.replaceState(null, '', '/');
  const server = new StandInServer();
  server.addChat({ id: 'garden', title: 'Garden' });
  const { store } = await showPart(<FrameWithChats><ChatPage /></FrameWithChats>, { server });
  fireEvent.click(await screen.findByRole('link', { name: /Garden/ }));
  expect(screen.getByRole('heading', { level: 1, name: 'Garden' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Water it' } });
  expect(store.getState().drafts.get('garden')?.text).toBe('Water it');
  restoreWidth();
});

it('leaves a page as it was while the person goes to another one', () => {
  window.history.replaceState(null, '', '/models');
  const { result, rerender } = renderHook(() => usePageAddress('/models'));
  window.history.pushState(null, '', '/chat?edit=other');
  rerender();
  expect(result.current.params.get('edit')).toBeNull();
});
