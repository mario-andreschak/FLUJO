/**
 * Settings → Advanced → Context management → "Move large tool results to a
 * resource" (issues #1226 and #1491): one slider from Off over Automatic to
 * 1 MB, plus a line limit.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ToolResultLimitSettings from '@/frontend/components/Settings/ToolResultLimitSettings';

type Values = {
  toolResultTruncationEnabled: boolean;
  toolResultLimitMode: 'auto' | 'custom';
  toolResultMaxBytes: number;
  toolResultMaxLines: number;
};

const NAME = 'Move large tool results to a resource';

describe('ToolResultLimitSettings', () => {
  const originalFetch = global.fetch;
  let current: Values;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    current = { toolResultTruncationEnabled: false, toolResultLimitMode: 'auto', toolResultMaxBytes: 256 * 1024, toolResultMaxLines: 10_000 };
    fetchMock = jest.fn(async (input: string, init?: RequestInit) => {
      if (input !== '/api/tool-result-limit') throw new Error(`Unexpected fetch: ${input}`);
      if (init?.method === 'PATCH') current = { ...current, ...JSON.parse(String(init.body)) };
      return { ok: true, json: async () => ({ settings: current }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    if (originalFetch) global.fetch = originalFetch;
    else delete (global as { fetch?: typeof fetch }).fetch;
  });

  const patches = () => fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init.body)));

  it('starts at Off, says results go to the model whole and explains the safety net', async () => {
    render(<ToolResultLimitSettings />);
    const slider = await screen.findByRole('slider', { name: NAME });
    expect(slider).toHaveAttribute('aria-valuetext', 'Off');
    expect(slider).toHaveAttribute('aria-valuemax', '7');
    expect(screen.getByText('Off: every tool result goes to the model whole.')).toBeInTheDocument();
    expect(screen.getByText(/Safety net, always on: a single result larger than half of the model’s context window/)).toBeInTheDocument();
    expect(screen.getByText('1 MB')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Line limit' })).toBeEnabled();
  });

  it('saves the line limit at Off too, because AI steps with their own size limit still use it', async () => {
    render(<ToolResultLimitSettings />);
    const lines = await screen.findByRole('spinbutton', { name: 'Line limit' });
    expect(screen.getByText(/While the slider is at Off, the line limit applies only to AI steps set to Automatic or a custom size/)).toBeInTheDocument();
    fireEvent.change(lines, { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save line limit' }));
    await waitFor(() => expect(patches()).toEqual([{ toolResultMaxLines: 50_000 }]));
    expect(await screen.findByText('Saved. The next tool call uses the new setting.')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: NAME })).toHaveAttribute('aria-valuetext', 'Off');
  });

  it('saves the size the slider is moved to, in bytes, and shows it', async () => {
    render(<ToolResultLimitSettings />);
    const slider = await screen.findByRole('slider', { name: NAME });
    fireEvent.change(slider, { target: { value: '5' } });
    await waitFor(() => expect(patches()).toEqual([
      { toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 256 * 1024 },
    ]));
    expect(await screen.findByText('Saved. The next tool call uses the new setting.')).toBeInTheDocument();
    expect(slider).toHaveAttribute('aria-valuetext', '256 KB');
    expect(screen.getByText('Results larger than 256 KB are moved to a resource.')).toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '7' } });
    await waitFor(() => expect(patches()).toContainEqual(
      { toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 1024 * 1024 },
    ));
    await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', '1 MB'));

    fireEvent.change(slider, { target: { value: '1' } });
    await waitFor(() => expect(patches()).toContainEqual({ toolResultTruncationEnabled: true, toolResultLimitMode: 'auto' }));
    expect(await screen.findByText(/Between 16 KB and 64 KB, growing with the model’s context window/)).toBeInTheDocument();

    fireEvent.change(slider, { target: { value: '0' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ toolResultTruncationEnabled: false }));
    await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', 'Off'));
  });

  it('sends quick moves one after another and skips the ones a newer move replaced', async () => {
    render(<ToolResultLimitSettings />);
    const slider = await screen.findByRole('slider', { name: NAME });
    const answers: Array<() => void> = [];
    fetchMock.mockImplementation(async (_input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      await new Promise<void>((resolve) => answers.push(resolve));
      current = { ...current, ...body };
      return { ok: true, json: async () => ({ settings: current }) };
    });
    fireEvent.change(slider, { target: { value: '2' } });
    await waitFor(() => expect(answers).toHaveLength(1));
    // While 32 KB is on its way, three more moves wait; only the last one is sent.
    fireEvent.change(slider, { target: { value: '3' } });
    fireEvent.change(slider, { target: { value: '0' } });
    fireEvent.change(slider, { target: { value: '4' } });
    expect(patches()).toEqual([{ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 }]);
    answers[0]();
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(patches().at(-1)).toEqual({ toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 128 * 1024 });
    answers[1]();
    expect(await screen.findByText('Saved. The next tool call uses the new setting.')).toBeInTheDocument();
    expect(patches()).toHaveLength(2);
    expect(slider).toHaveAttribute('aria-valuetext', '128 KB');
  });

  it('keeps a saved size that is none of the stops on a stop of its own', async () => {
    current = { ...current, toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 50 * 1024 };
    render(<ToolResultLimitSettings />);
    const slider = await screen.findByRole('slider', { name: NAME });
    expect(slider).toHaveAttribute('aria-valuetext', '50 KB');
    expect(slider).toHaveAttribute('aria-valuemax', '8');
    expect(patches()).toEqual([]);
  });

  it('keeps a line limit typed but not saved yet when the slider is moved', async () => {
    render(<ToolResultLimitSettings />);
    const lines = await screen.findByRole('spinbutton', { name: 'Line limit' });
    fireEvent.change(lines, { target: { value: '50000' } });
    fireEvent.change(screen.getByRole('slider', { name: NAME }), { target: { value: '2' } });
    await waitFor(() => expect(patches()).toEqual([
      { toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 32 * 1024 },
    ]));
    expect(await screen.findByText('Saved. The next tool call uses the new setting.')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Line limit' })).toHaveValue(50_000);
    expect(screen.getByRole('button', { name: 'Save line limit' })).toBeEnabled();
  });

  it('saves the line limit while the limit is on and refuses a bad one', async () => {
    current = { ...current, toolResultTruncationEnabled: true, toolResultLimitMode: 'custom', toolResultMaxBytes: 64 * 1024 };
    render(<ToolResultLimitSettings />);
    const lines = await screen.findByRole('spinbutton', { name: 'Line limit' });
    expect(lines).toBeEnabled();
    fireEvent.change(lines, { target: { value: '-1' } });
    expect(screen.getByText('Enter a whole number from 0 to 10,000,000.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save line limit' })).toBeDisabled();
    fireEvent.change(lines, { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save line limit' }));
    await waitFor(() => expect(patches()).toEqual([{ toolResultMaxLines: 500 }]));
  });

  it('says so when the setting cannot be loaded or saved, and shows what is still saved', async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: false, json: async () => ({}) }));
    const { unmount } = render(<ToolResultLimitSettings />);
    expect(await screen.findByText('Could not load the tool result size limit.')).toBeInTheDocument();
    unmount();

    render(<ToolResultLimitSettings />);
    const slider = await screen.findByRole('slider', { name: NAME });
    fetchMock.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: 'save-failed' }) }));
    fireEvent.change(slider, { target: { value: '3' } });
    expect(await screen.findByText('Could not save the tool result size limit. Try again.')).toBeInTheDocument();
    expect(slider).toHaveAttribute('aria-valuetext', 'Off');
  });
});
