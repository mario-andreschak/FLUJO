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
  fireEvent.click(screen.getByRole('switch', { name: 'Also while you are using FLUJO' }));
  expect(notificationPreferences()).toEqual({ wanted: true, always: true, sound: false });
  fireEvent.click(chats());
  expect(notificationPreferences()).toEqual({ wanted: false, always: true, sound: false });
  expect(screen.queryByRole('switch', { name: 'With a sound' })).not.toBeInTheDocument();
});

it('offers on a phone the messages to the phone instead, because its browser shows no notifications of a page', () => {
  browserWith('default');
  const agent = jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile Safari/537.36');
  render(<NotificationSettings />);
  expect(screen.getByRole('switch', { name: 'Tell me on this phone' })).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'When a chat needs you or is finished' })).not.toBeInTheDocument();
  agent.mockRestore();
});

it.each([['denied', /Your browser blocks notifications/], [undefined, /only on the computer FLUJO runs on/]] as const)(
  'says what to do when the browser does not allow it (%s)', (permission, text) => {
    browserWith(permission);
    render(<NotificationSettings />);
    expect(chats()).toBeDisabled();
    expect(screen.getByText(text)).toBeInTheDocument();
  },
);
