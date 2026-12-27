/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useModelTest } from '@/frontend/components/models/list/useModelTest';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { getModelService } from '@/frontend/services/model';

const onTested = jest.fn();
function Page() {
  const { openTest, dialog } = useModelTest({ id: 'silent', name: 'silent', displayName: 'Silent' }, { isUnsaved: false, onTested });
  return <><button onClick={openTest}>Try it</button>{dialog}</>;
}

it('ends the test in FLUJO when its window is closed, when it is started again and when the page is left', async () => {
  const signals: AbortSignal[] = [];
  jest.spyOn(getModelService(), 'testModel').mockImplementation((_model, signal) => {
    signals.push(signal!);
    return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
  });
  const page = render(<I18nProvider><Page /></I18nProvider>);
  const tryIt = () => act(async () => { fireEvent.click(screen.getByText('Try it')); });
  await tryIt();
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]); });
  expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  await tryIt();
  await tryIt();
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, false]);
  page.unmount();
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, true]);
  expect(onTested).not.toHaveBeenCalled();
});
