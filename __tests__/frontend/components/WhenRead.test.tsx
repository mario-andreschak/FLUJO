import { render, screen } from '@testing-library/react';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { Fold, SettingRow } from '@/frontend/components/ui';
import { RequestError } from '@/frontend/utils/request';

/** `toBeVisible` takes a part of something hidden for hidden, but CSS lets a part be seen again. */
const isSeen = (text: string) => getComputedStyle(screen.getByText(text)).visibility !== 'hidden';

const show = (value: string | undefined, failure?: unknown) => (
  <WhenRead from={{ value, failure }} usually="most people">
    {(name) => (
      <>
        <h3>Heading</h3>
        <SettingRow label="Name">{() => <button>{name}</button>}</SettingRow>
        <Fold title="More">nothing</Fold>
        <Fold title={<span data-value>{name} and more</span>}>nothing</Fold>
      </>
    )}
  </WhenRead>
);

it('keeps the place with the names that are known, and shows no value nobody has read', () => {
  let height = 120;
  const size = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, width: 300, height, top: 0, right: 300, bottom: height, left: 0, toJSON: () => ({}) }));
  const { container, rerender } = render(show(undefined));
  expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  expect(isSeen('Heading')).toBe(true);
  expect(isSeen('Name')).toBe(true);
  expect(isSeen('More')).toBe(true);
  expect(isSeen('most people')).toBe(false);
  expect(isSeen('most people and more')).toBe(false);
  expect(container.querySelector('[inert]')).toContainElement(screen.getByText('Name'));
  expect(container.querySelector('[data-keeps-reading-room]')).toHaveStyle({ minHeight: '120px' });
  height = 80;
  rerender(show('Ana'));
  expect(container.querySelector('[data-keeps-reading-room]')).toHaveStyle({ minHeight: '120px' });
  expect(screen.queryByText('most people')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Ana' })).toBeVisible();
  expect(container.querySelector('[inert]')).toBeNull();
  size.mockRestore();
});

it('keeps the place while FLUJO tries again, and gives it up when FLUJO says no', () => {
  const { rerender } = render(show(undefined, new RequestError('broken', 500)));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(isSeen('Name')).toBe(true);
  rerender(show(undefined, new RequestError('ADMIN_REQUIRED', 403)));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.queryByText('Name')).not.toBeInTheDocument();
});
