import { act, fireEvent, render, screen } from '@testing-library/react';
import NotificationSettings from '@/frontend/components/Settings/NotificationSettings';
import { notificationPreferences } from '@/frontend/notifications/preferences';

const chats = () => screen.getByRole('switch', { name: 'When a chat needs you or is finished' });

function browserWith(permission: NotificationPermission | undefined, answer: NotificationPermission = 'granted') {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: permission !== undefined });
  const stand = { permission, requestPermission: jest.fn(async () => { stand.permission = answer; return answer; }) };
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: stand });
  return stand;
}

beforeEach(() => window.localStorage.clear());

it('asks the browser only when the person turns it on, then offers the sound', async () => {
  const browser = browserWith('default');
  render(<NotificationSettings />);
  expect(chats()).not.toBeChecked();
  expect(browser.requestPermission).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(chats()); });
  expect(browser.requestPermission).toHaveBeenCalledTimes(1);
  expect(chats()).toBeChecked();
  fireEvent.click(screen.getByRole('switch', { name: 'With a sound' }));
  expect(notificationPreferences()).toEqual({ wanted: true, sound: false });
  fireEvent.click(chats());
  expect(notificationPreferences()).toEqual({ wanted: false, sound: false });
  expect(screen.queryByRole('switch', { name: 'With a sound' })).not.toBeInTheDocument();
});

it.each([['denied', /Your browser blocks notifications/], [undefined, /only on the computer FLUJO runs on/]] as const)(
  'says what to do when the browser does not allow it (%s)', (permission, text) => {
    browserWith(permission);
    render(<NotificationSettings />);
    expect(chats()).toBeDisabled();
    expect(screen.getByText(text)).toBeInTheDocument();
  },
);
