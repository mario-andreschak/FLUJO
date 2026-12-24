import 'fake-indexeddb/auto';
import { createDeviceStorage, type DeviceNews, type UnsentMessage } from '@/frontend/chat/store/deviceStorage';
import type { ChatDraft } from '@/frontend/chat/store/state';
import { waitUntil } from '../../helpers/waitFor';

let names = 0;
const newName = () => `device-test-${names += 1}`;
const nothing = new Map<string, Blob>();
const draft = (updatedAt: number, text: string, more: Partial<ChatDraft> = {}): ChatDraft => ({
  chat: 'a', text, files: [], updatedAt, ...more,
});
const file = (id: string) => ({ id, name: `${id}.txt`, size: 5, type: 'text/plain' });
const message = (more: Partial<UnsentMessage> = {}): UnsentMessage => ({
  clientId: 'message-1', chat: 'a', text: 'Hello', when: 'now', createdAt: 10, ...more,
});

describe('what this device keeps', () => {
  it('is there again after a reload', async () => {
    const name = newName();
    const before = createDeviceStorage(name);
    await before.putDraft(draft(1, 'Hello', { files: [file('f')] }), new Map([['f', new Blob(['bytes'])]]));
    await before.putUnsent(message());
    await before.putPlace('a', { messageId: 'm', offset: 4 });
    const after = createDeviceStorage(name);
    expect(await after.readAll()).toEqual({
      drafts: [draft(1, 'Hello', { files: [file('f')] })],
      unsent: [message()],
      places: [{ chat: 'a', messageId: 'm', offset: 4 }],
    });
    expect(await (await after.readFile('f'))!.text()).toBe('bytes');
  });

  it('is kept apart per name, which names the workspace', async () => {
    const [one, two] = [createDeviceStorage(newName()), createDeviceStorage(newName())];
    await one.putDraft(draft(1, 'Hello'), nothing);
    expect((await two.readAll()).drafts).toEqual([]);
  });

  it('is the newest draft, also when two windows write at the same time', async () => {
    const name = newName();
    const [one, two] = [createDeviceStorage(name), createDeviceStorage(name)];
    await Promise.all([one.putDraft(draft(5, 'Newer'), nothing), two.putDraft(draft(4, 'Older'), nothing)]);
    expect((await one.readAll()).drafts).toEqual([draft(5, 'Newer')]);
    await two.putDraft(draft(6, ''), nothing);
    expect((await one.readAll()).drafts).toEqual([]);
  });

  it('has the bytes of a file only as long as a draft has the file', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(1, '', { files: [file('f'), file('g')] }), new Map([['f', new Blob(['one'])], ['g', new Blob(['two'])]]));
    await device.putDraft(draft(2, 'Text', { files: [file('g')] }), nothing);
    expect(await device.readFile('f')).toBeUndefined();
    expect(await (await device.readFile('g'))!.text()).toBe('two');
    await device.putUnsent(message(), 'a');
    expect(await device.readFile('g')).toBeUndefined();
  });

  it('has the bytes of a file until its message is with the server, also when another window took the file out', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(1, 'Look', { files: [file('f')] }), new Map([['f', new Blob(['one'])]]));
    await device.putUnsent(message({ files: [file('f')] }), 'a');
    expect(await (await device.readFile('f'))!.text()).toBe('one');
    await device.putDraft(draft(11, 'Look', { files: [file('f')] }), nothing);
    await device.putDraft(draft(12, 'Look'), nothing);
    expect(await (await device.readFile('f'))!.text()).toBe('one');
    await device.dropUnsent('message-1');
    expect(await device.readFile('f')).toBeUndefined();
  });

  it('moves a draft to the messages on their way in one step, but not a newer draft', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(9, 'Hello'), nothing);
    await device.putUnsent(message(), 'a');
    expect(await device.readAll()).toMatchObject({ drafts: [], unsent: [message()] });
    await device.putDraft(draft(11, 'Next'), nothing);
    await device.putUnsent(message({ clientId: 'message-2' }), 'a');
    expect((await device.readAll()).drafts).toEqual([draft(11, 'Next')]);
    await device.dropUnsent('message-1');
    expect((await device.readAll()).unsent.map(({ clientId }) => clientId)).toEqual(['message-2']);
  });

  it('forgets chats completely', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(1, 'Hello', { files: [file('f')] }), new Map([['f', new Blob(['one'])]]));
    await device.putDraft(draft(1, 'Other', { chat: 'b' }), nothing);
    await device.putUnsent(message());
    await device.putPlace('a', { messageId: 'm', offset: 4 });
    await device.putUnsent(message({ clientId: 'later', createdAt: 21 }));
    await device.forgetChats(['a'], 20);
    expect(await device.readAll()).toEqual({ drafts: [draft(1, 'Other', { chat: 'b' })], unsent: [message({ clientId: 'later', createdAt: 21 })], places: [] });
    expect(await device.readFile('f')).toBeUndefined();
  });

  it('opens the storage again after it could not be opened', async () => {
    const device = createDeviceStorage(newName());
    const open = jest.spyOn(indexedDB, 'open').mockImplementationOnce(() => { throw new Error('Blocked'); });
    await expect(device.readAll()).rejects.toThrow('Blocked');
    open.mockRestore();
    expect(await device.readAll()).toEqual({ drafts: [], unsent: [], places: [] });
  });

  it('opens the storage again after the browser closed it', async () => {
    const name = newName();
    const device = createDeviceStorage(name);
    await device.putDraft(draft(1, 'Hello'), nothing);
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    await device.putDraft(draft(2, 'Again'), nothing);
    expect((await device.readAll()).drafts).toEqual([draft(2, 'Again')]);
  });

  it('tells the other windows, not itself, and only those of the same name', async () => {
    const name = newName();
    const [one, two, other] = [createDeviceStorage(name), createDeviceStorage(name), createDeviceStorage(newName())];
    const heard: Array<[string, DeviceNews]> = [];
    const ends = [
      one.listen(news => heard.push(['one', news])),
      two.listen(news => heard.push(['two', news])),
      other.listen(news => heard.push(['other', news])),
    ];
    await one.putDraft(draft(5, 'Hello'), nothing);
    await one.putDraft(draft(4, 'Too old'), nothing);
    await one.putUnsent(message(), 'a');
    await one.dropUnsent('message-1');
    await waitUntil(() => heard.length === 3);
    expect(heard).toEqual([
      ['two', { draft: draft(5, 'Hello') }],
      ['two', { draft: draft(10, '') }],
      ['two', { sent: 'message-1' }],
    ]);
    ends.forEach(end => end());
  });
});
