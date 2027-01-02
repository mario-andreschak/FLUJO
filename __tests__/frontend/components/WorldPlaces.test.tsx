/** @jest-environment ./jest.environment.jsdom.cjs */
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { appViews } from '@/frontend/appViews/views';
import { panelRoute } from '@/frontend/components/AvatarWorld/AvatarPanelBridge';
import FarLights from '@/frontend/components/AvatarWorld/FarLights';
import PlaceSheet from '@/frontend/components/AvatarWorld/PlaceSheet';
import { installChangeStream } from '../../helpers/changeStream';
import { letTheBrowserMeasure } from '../../helpers/browserParts';

beforeAll(letTheBrowserMeasure);
beforeEach(() => {
  installChangeStream();
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
});

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });

async function openPlace(place: ComponentProps<typeof PlaceSheet>['place'], objects: object[] | undefined) {
  const asked: string[] = [];
  global.fetch = (async (address: string) => {
    asked.push(address);
    return { ok: objects !== undefined, status: objects ? 200 : 503, json: async () => ({ objects }) };
  }) as unknown as typeof fetch;
  const does = { onClose: jest.fn(), onNavigate: jest.fn(), onResource: jest.fn(), onTalk: jest.fn(), onAction: jest.fn() };
  render(<PlaceSheet place={place} isBusy={false} {...does} />);
  const before = screen.queryByRole('status')?.textContent;
  await settle();
  return { asked, before, ...does };
}

it('has everything of its place, says how each thing stands in plain words, and opens it', async () => {
  const objects = [
    { id: 'm1', name: 'Launch', kind: 'meeting', state: 'completed', href: '/chat?conversation=m1' },
    { id: 'm2', name: 'Prices', kind: 'meeting', state: 'draft', href: '/chat?conversation=m2' },
  ];
  const { asked, onNavigate } = await openPlace('meetings', objects);
  expect(asked[0]).toBe('/api/avatar/world?kind=meeting');
  expect(screen.getByRole('button', { name: /Launch/ }).textContent).toContain('Done');
  expect(screen.getByRole('button', { name: /Prices/ }).textContent).not.toContain('draft');
  fireEvent.click(screen.getByRole('button', { name: /Launch/ }));
  expect(onNavigate).toHaveBeenCalledWith('/chat?conversation=m1');
});

it('shows thousands of things without making a row for each at once', async () => {
  await openPlace('packages', Array.from({ length: 2_000 }, (_, index) => ({ id: `p${index}`, name: `Package ${index}`, kind: 'package', state: 'v1', href: '/packages' })));
  const rows = screen.getAllByRole('listitem').length;
  expect(rows).toBeGreaterThan(5);
  expect(rows).toBeLessThan(500);
});

it('says when its things cannot be read at the moment, and when there are none', async () => {
  await openPlace('flows', undefined);
  expect(screen.getByRole('status').textContent).toContain('unavailable');
  cleanup();
  await openPlace('flows', []);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it('says that it is still reading, and nothing about a place that holds no things', async () => {
  expect((await openPlace('flows', [])).before).toBe('Loading…');
  expect(screen.getByText('This place starts with you.')).toBeTruthy();
  cleanup();
  expect((await openPlace('models', [])).before).toBeUndefined();
  expect(screen.queryByText('This place starts with you.')).toBeNull();
});

it('opens a view where the apps are, and begins a new chat where the chats are', async () => {
  const harbor = await openPlace('apps', []);
  fireEvent.click(screen.getByRole('button', { name: 'Open a view' }));
  expect(appViews.getState().choosing).toEqual({ spot: 'window' });
  expect(harbor.onAction).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /New chat/ })).toBeNull();
  cleanup();
  const archive = await openPlace('archive', []);
  fireEvent.click(screen.getByRole('button', { name: /^New chat/ }));
  expect(panelRoute(archive.onNavigate.mock.lastCall[0], window.location.origin, 'mine')).toBe('/?workspace=mine&avatarEmbed=1');
  expect(archive.onAction).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Open a view' })).toBeNull();
});

it('draws the far things as one still picture, and nothing when there are none', () => {
  const { container, rerender } = render(<FarLights count={2_000} />);
  expect(container.querySelectorAll('canvas')).toHaveLength(1);
  expect(container.childElementCount).toBe(1);
  rerender(<FarLights count={0} />);
  expect(container.childElementCount).toBe(0);
});
