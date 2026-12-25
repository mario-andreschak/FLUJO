import { act, render, screen } from '@testing-library/react';
import KeepAwakeSettings from '@/frontend/components/Settings/KeepAwakeSettings';
import type { KeepAwakeView } from '@/shared/keepAwake';
import { chooseOption } from '../../helpers/chooseOption';

const LABEL = 'Keep the computer awake while agents work';
const mockRequest = jest.fn();
jest.mock('@/frontend/utils/request', () => ({
  ...jest.requireActual('@/frontend/utils/request'), request: (...args: unknown[]) => mockRequest(...args),
}));

async function show(view: KeepAwakeView): Promise<void> {
  mockRequest.mockReset().mockImplementation(async (_address: string, _method?: string, body?: Partial<KeepAwakeView>) => ({ ...view, ...body }));
  await act(async () => { render(<KeepAwakeSettings />); });
}

it('stays awake when plugged in unless the person chooses something else, which is saved at once', async () => {
  await show({ keepAwake: 'plugged-in', mayFallAsleep: true });
  expect(screen.getByRole('combobox', { name: LABEL })).toHaveTextContent('When plugged in');
  await chooseOption(LABEL, 'Always');
  expect(mockRequest).toHaveBeenLastCalledWith('/api/keep-awake', 'PUT', { keepAwake: 'always' });
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: LABEL })).toHaveTextContent('Always');
});

it('says on a server why there is nothing to choose', async () => {
  await show({ keepAwake: 'plugged-in', mayFallAsleep: false });
  expect(screen.getByText(/runs on a server or in a container/)).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: LABEL })).toHaveAttribute('aria-disabled', 'true');
});
