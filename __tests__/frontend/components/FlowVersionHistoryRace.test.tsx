import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Flow } from '@/shared/types/flow';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';

const pending = new Map<string, (record: { flow: Flow }) => void>();
const mockGetFlowVersion = jest.fn((_flowId: string, versionId: string) => new Promise((resolve) => { pending.set(versionId, resolve); }));

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    listFlowVersions: jest.fn(async () => [
      { versionId: 'v-new', savedAt: Date.UTC(2026, 11, 2), nodeCount: 2, edgeCount: 1 },
      { versionId: 'v-old', savedAt: Date.UTC(2026, 11, 1), nodeCount: 1, edgeCount: 0 },
    ]),
    getFlowVersion: (flowId: string, versionId: string) => mockGetFlowVersion(flowId, versionId),
  },
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: mockUseAskFlujo, useAskFlujoPage: mockUseAskFlujoPage,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowPreview', () => ({
  FlowPreview: ({ flow }: { flow: Flow }) => <div>Preview of {flow.name}</div>,
}));

import { I18nProvider } from '@/frontend/contexts/I18nContext';
import FlowVersionHistoryDialog from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FlowVersionHistoryDialog';

const flowNamed = (name: string) => ({ id: 'f1', name, nodes: [], edges: [] }) as unknown as Flow;

it('restores the version the user picked last, even when an earlier pick answers later (#1509)', async () => {
  const onRestore = jest.fn();
  render(<I18nProvider><FlowVersionHistoryDialog open flowId="f1" onClose={jest.fn()} onRestore={onRestore} /></I18nProvider>);
  const items = await screen.findAllByRole('button', { name: /connection|edge/i });
  fireEvent.click(items[1]);
  fireEvent.click(items[0]);
  await act(async () => pending.get('v-new')!({ flow: flowNamed('Newer') }));
  await act(async () => pending.get('v-old')!({ flow: flowNamed('Older') }));
  expect(await screen.findByText('Preview of Newer')).toBeInTheDocument();
  expect(screen.queryByText('Preview of Older')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /restore/i }));
  await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1));
  expect(onRestore.mock.calls[0][0].name).toBe('Newer');
});

it('shows the pick-a-version hint, not a spinner, after closing mid-load and reopening (#1509)', async () => {
  const dialog = (open: boolean) => <I18nProvider><FlowVersionHistoryDialog open={open} flowId="f1" onClose={jest.fn()} onRestore={jest.fn()} /></I18nProvider>;
  const { rerender } = render(dialog(true));
  fireEvent.click((await screen.findAllByRole('button', { name: /connection|edge/i }))[0]);
  expect(screen.getByRole('progressbar')).toBeInTheDocument();
  rerender(dialog(false));
  rerender(dialog(true));
  await screen.findAllByRole('button', { name: /connection|edge/i });
  await act(async () => pending.get('v-new')!({ flow: flowNamed('Late') }));
  expect(screen.getByText('Select a version to preview it.')).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.queryByText('Preview of Late')).not.toBeInTheDocument();
});
