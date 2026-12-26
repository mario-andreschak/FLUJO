import type { ChatWindow } from '../../chat/chatWindow';
import { openWindow, settle } from '../../chat/chatWindow';
import { StandInDevice, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const text = (page: ChatWindow) => page.state().drafts.get('a')?.text;
const never = () => new Promise<void>(() => undefined);

function chat() {
  const server = new StandInServer();
  server.addChat({ id: 'a' });
  const device = new StandInDevice();
  const open = () => openWindow(server, { chat: 'a', device });
  /** Nothing the page began goes on, but what is done at once counts. */
  const leave = (page: ChatWindow) => {
    window.dispatchEvent(new Event('pagehide'));
    page.stop();
    device.busy = Promise.resolve();
  };
  return { device, open, leave };
}

describe('words that stand in a box when the page goes away', () => {
  it('are there again when this device had not been read yet, behind what stood in the box before', async () => {
    const { device, open, leave } = chat();
    const first = await open();
    first.store.changeDraft('a', { text: 'From yesterday' });
    await settle();
    first.stop();
    device.busy = never();
    const early = await open();
    early.store.changeDraft('a', { text: 'Typed at once' });
    await settle();
    leave(early);
    const next = await open();
    expect(text(next)).toBe('From yesterday\n\nTyped at once');
    next.stop();
    const later = await open();
    expect(text(later)).toBe('From yesterday\n\nTyped at once');
    later.stop();
  });

  it('are there again when writing them was cut off', async () => {
    const { device, open, leave } = chat();
    const page = await open();
    page.store.changeDraft('a', { text: 'One' });
    await settle();
    device.busy = never();
    page.store.changeDraft('a', { text: 'One two' });
    page.store.changeDraft('a', { text: 'One two three' });
    leave(page);
    const next = await open();
    expect(text(next)).toBe('One two three');
    await settle();
    expect(device.drafts.get('a')?.text).toBe('One two three');
    next.stop();
  });

  it('do not come back when the page went on after all and sent them', async () => {
    const { device, open } = chat();
    const page = await open();
    device.busy = never();
    page.store.changeDraft('a', { text: 'Good morning' });
    window.dispatchEvent(new Event('pagehide'));
    expect(device.left.size).toBe(1);
    device.busy = Promise.resolve();
    page.store.send('a', { text: 'Good morning', when: 'now' });
    await settle();
    expect(device.left.size).toBe(0);
    page.stop();
    const next = await open();
    expect(text(next)).toBeUndefined();
    next.stop();
  });

  it('are not left when the device has them', async () => {
    const { device, open } = chat();
    const page = await open();
    page.store.changeDraft('a', { text: 'Safe' });
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(device.left.size).toBe(0);
    expect(device.drafts.get('a')?.text).toBe('Safe');
    page.stop();
  });
});
