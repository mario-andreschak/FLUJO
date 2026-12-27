import 'fake-indexeddb/auto';
import { createDeviceStorage, deviceOfThisPage, type DeviceNews, type DeviceStorage, type UnsentMessage } from '@/frontend/chat/store/deviceStorage';
import { boxIn, NEW_CHAT, type ChatDraft } from '@/frontend/chat/store/state';
import { forgetWhatHasNoPerson } from '@/frontend/utils/leftBehind';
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
const revision = (updatedAt: number, chat = 'a') => ({ chat, updatedAt, revision: undefined as string | undefined });

describe('several people at one browser', () => {
  const { fetch } = globalThis;
  afterEach(() => { globalThis.fetch = fetch; });

  it('find only what they wrote themselves', async () => {
    let answer = { mode: 'on', user: { id: 'anna' } as { id: string } | null };
    globalThis.fetch = (async () => Response.json(answer)) as typeof fetch;
    await createDeviceStorage().putUnsent(message());
    answer = { mode: 'on', user: { id: 'ben' } };
    expect((await createDeviceStorage().readAll()).unsent).toEqual([]);
    answer = { mode: 'off', user: null };
    expect((await createDeviceStorage().readAll()).unsent).toEqual([]);
    answer = { mode: 'on', user: { id: 'anna' } };
    expect((await createDeviceStorage().readAll()).unsent).toEqual([message()]);
  });

  it('get nothing as long as it is not known who is there', async () => {
    let answer = Response.json({}, { status: 503 });
    globalThis.fetch = (async () => answer) as typeof fetch;
    const device = createDeviceStorage();
    await expect(device.readAll()).rejects.toThrow('HTTP 503');
    answer = Response.json({ mode: 'on', user: null });
    await expect(device.readAll()).rejects.toThrow('Nobody is signed in.');
    answer = Response.json({ mode: 'on', user: { id: 'carla' } });
    expect((await device.readAll()).unsent).toEqual([]);
  });
});

describe('trying an agent beside its steps', () => {
  const deviceWhileTrying = (agent: string, name: string) => {
    const frameElement = { getAttribute: (named: string) => named === 'data-tried-agent' ? agent : null };
    Object.assign(globalThis, { window: { frameElement } });
    const device = deviceOfThisPage(name);
    Reflect.deleteProperty(globalThis, 'window');
    return device;
  };
  const words = (text: string, updatedAt = 1) => draft(updatedAt, text, { chat: NEW_CHAT });
  const newChatOf = async (device: DeviceStorage) => (await device.readAll()).drafts.find(({ chat }) => chat === NEW_CHAT);

  it('leaves the box on Start alone, and has one box per agent', async () => {
    const name = newName();
    const [start, invoices, report] = [createDeviceStorage(name), deviceWhileTrying('invoices', name), deviceWhileTrying('report', name)];
    await start.putDraft(words('Half a question'), nothing);
    expect(await newChatOf(invoices)).toBeUndefined();
    await invoices.putDraft(words('A test', 2), nothing);
    expect(await newChatOf(invoices)).toEqual(words('A test', 2));
    expect(await newChatOf(report)).toBeUndefined();

    await invoices.putUnsent(message({ chat: 'tried', createdAt: 9 }), revision(2, NEW_CHAT));
    expect(await newChatOf(invoices)).toBeUndefined();
    expect(await start.readAll()).toMatchObject({ drafts: [words('Half a question')], unsent: [{ chat: 'tried' }] });
  });

  it('shares every other chat, and hears nothing about the box on Start', async () => {
    const name = newName();
    const [start, trying] = [createDeviceStorage(name), deviceWhileTrying('invoices', name)];
    const [heardOnStart, heardWhileTrying]: DeviceNews[][] = [[], []];
    const ends = [start.listen(news => heardOnStart.push(news)), trying.listen(news => heardWhileTrying.push(news))];
    await start.putDraft(words('Half a question'), nothing);
    await trying.putDraft(words('A test', 2), nothing);
    await start.putDraft(draft(3, 'In a chat'), nothing);
    await trying.dropUnsent('message-1');
    await waitUntil(() => heardWhileTrying.length === 1 && heardOnStart.length === 2);
    expect(heardWhileTrying).toEqual([{ draft: draft(3, 'In a chat') }]);
    expect(heardOnStart).toEqual([{ draft: expect.not.objectContaining({ chat: NEW_CHAT }) }, { sent: 'message-1' }]);
    for (const end of ends) end();
  });
});

describe('what a page leaves that goes away', () => {
  const { fetch } = globalThis;
  let kept: Record<string, string>;
  beforeEach(() => {
    kept = {};
    const localStorage = Object.defineProperties(kept, {
      getItem: { value: (key: string) => kept[key] ?? null },
      setItem: { value: (key: string, value: string) => { kept[key] = value; } },
      removeItem: { value: (key: string) => { delete kept[key]; } },
    });
    Object.assign(globalThis, { window: { localStorage } });
  });
  afterEach(() => {
    globalThis.fetch = fetch;
    Reflect.deleteProperty(globalThis, 'window');
  });
  const isHere = (id: string) => { globalThis.fetch = (async () => Response.json({ mode: 'on', user: { id } })) as typeof fetch; };
  const left = (text: string) => ({ drafts: [draft(1, text)], beforeReading: true });
  const pageOf = async (person: string) => {
    isHere(person);
    const device = createDeviceStorage();
    await device.readAll();
    return device;
  };

  it('is taken once, by the next page of the same person', async () => {
    (await pageOf('anna')).leaveDrafts(left('For Anna only'));
    expect((await pageOf('ben')).takeLeftDrafts()).toEqual([]);
    expect((await pageOf('anna')).takeLeftDrafts()).toEqual([left('For Anna only')]);
    expect((await pageOf('anna')).takeLeftDrafts()).toEqual([]);
  });

  it('is kept also when the page did not know yet who was there, until somebody signs in', async () => {
    createDeviceStorage().leaveDrafts(left('Written very early'));
    expect((await pageOf('anna')).takeLeftDrafts()).toEqual([left('Written very early')]);
    createDeviceStorage().leaveDrafts(left('Nobody knows whose this is'));
    (await pageOf('anna')).leaveDrafts(left('For Anna only'));
    forgetWhatHasNoPerson();
    expect((await pageOf('ben')).takeLeftDrafts()).toEqual([]);
    expect((await pageOf('anna')).takeLeftDrafts()).toEqual([left('For Anna only')]);
  });

  it('is gone when the page wrote it after all, and stays in its workspace', async () => {
    const [one, two] = [createDeviceStorage(newName()), createDeviceStorage(newName())];
    one.leaveDrafts(left('A thought'));
    expect(two.takeLeftDrafts()).toEqual([]);
    one.leaveDrafts(undefined);
    expect(kept).toEqual({});
  });

  it('waits for a page with the same box while an agent is tried beside its steps', () => {
    const name = newName();
    const start = createDeviceStorage(name);
    const onStart = { drafts: [draft(1, 'Half a question', { chat: NEW_CHAT })], beforeReading: true };
    start.leaveDrafts(onStart);
    Object.assign(window, { frameElement: { getAttribute: (named: string) => named === 'data-tried-agent' ? 'invoices' : null } });
    const trying = deviceOfThisPage(name);
    expect(trying.takeLeftDrafts()).toEqual([]);
    trying.leaveDrafts({ drafts: [draft(1, 'A test', { chat: NEW_CHAT })], beforeReading: false });
    expect(createDeviceStorage(name).takeLeftDrafts()).toEqual([
      onStart, { drafts: [draft(1, 'A test', { chat: boxIn(NEW_CHAT, 'try:invoices') })], beforeReading: false },
    ]);
  });
});

describe('what this device keeps', () => {
  it('is there again after a reload', async () => {
    const name = newName();
    const before = createDeviceStorage(name);
    await before.putDraft(draft(1, 'Hello', { files: [file('f')] }), new Map([['f', new Blob(['bytes'])]]));
    await before.putUnsent(message());
    await before.putPlace('a', { messageId: 'm', offset: 4 });
    await before.putOpened('a', ['1', '2'], true);
    await createDeviceStorage(name).putOpened('a', ['step:c'], true);
    await before.putOpened('a', ['2'], false);
    const after = createDeviceStorage(name);
    expect(await after.readAll()).toEqual({
      drafts: [draft(1, 'Hello', { files: [file('f')] })],
      unsent: [message()],
      places: [{ chat: 'a', messageId: 'm', offset: 4 }],
      opened: [{ chat: 'a', parts: ['1', 'step:c'] }],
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

  it('does not bring a sent draft back when its write arrives late', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(5, 'Sent'), nothing);
    await device.putUnsent(message({ createdAt: 6 }), revision(5));

    await device.putDraft(draft(5, 'Sent'), nothing);

    expect((await device.readAll()).drafts).toEqual([]);
    await device.putDraft(draft(6, 'New words'), nothing);
    expect((await device.readAll()).drafts).toEqual([draft(6, 'New words')]);
  });

  it('keeps words another window typed at the same millisecond as the sent draft', async () => {
    const name = newName();
    const [sending, typing] = [createDeviceStorage(name), createDeviceStorage(name)];
    const sent = draft(5, 'Sent', { revision: 'sent-revision' });
    const other = draft(5, 'Words from the other window', { revision: 'other-revision' });
    await sending.putDraft(sent, nothing);
    await typing.putDraft(other, nothing);

    await sending.putUnsent(message({ createdAt: 6 }), { ...revision(5), revision: 'sent-revision' });

    expect((await typing.readAll()).drafts).toEqual([other]);
  });

  it('has the bytes of a file only as long as a draft has the file', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(1, '', { files: [file('f'), file('g')] }), new Map([['f', new Blob(['one'])], ['g', new Blob(['two'])]]));
    await device.putDraft(draft(2, 'Text', { files: [file('g')] }), nothing);
    expect(await device.readFile('f')).toBeUndefined();
    expect(await (await device.readFile('g'))!.text()).toBe('two');
    await device.putUnsent(message(), revision(2));
    expect(await device.readFile('g')).toBeUndefined();
  });

  it('takes the bytes of a file with its message when no draft brought them, and keeps those it has', async () => {
    const device = createDeviceStorage(newName());
    await device.putUnsent(message({ files: [file('f')] }), revision(0), new Map([['f', new Blob(['one'])]]));
    await device.putUnsent(message({ files: [file('f')] }), revision(0), new Map([['f', new Blob(['two'])]]));
    expect(await (await device.readFile('f'))!.text()).toBe('one');
  });

  it('has the bytes of a file until its message is with the server, also when another window took the file out', async () => {
    const device = createDeviceStorage(newName());
    await device.putDraft(draft(1, 'Look', { files: [file('f')] }), new Map([['f', new Blob(['one'])]]));
    await device.putUnsent(message({ files: [file('f')] }), revision(1));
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
    await device.putUnsent(message(), revision(9));
    expect(await device.readAll()).toMatchObject({ drafts: [], unsent: [message()] });
    await device.putDraft(draft(11, 'Next'), nothing);
    await device.putUnsent(message({ clientId: 'message-2' }), revision(9));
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
    await device.putOpened('a', ['1'], true);
    await device.putUnsent(message({ clientId: 'later', createdAt: 21 }));
    await device.forgetChats(['a'], 20);
    expect(await device.readAll()).toEqual({ drafts: [draft(1, 'Other', { chat: 'b' })], unsent: [message({ clientId: 'later', createdAt: 21 })], places: [], opened: [] });
    expect(await device.readFile('f')).toBeUndefined();
  });

  it('goes on with what an earlier version of the page kept', async () => {
    const name = newName();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of ['drafts', 'places']) request.result.createObjectStore(store, { keyPath: 'chat' });
        request.result.createObjectStore('unsent', { keyPath: 'clientId' });
        request.result.createObjectStore('files');
        request.transaction!.objectStore('drafts').put(draft(1, 'Hello'));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    const device = createDeviceStorage(name);
    await device.putOpened('a', ['1'], true);
    expect(await device.readAll()).toMatchObject({ drafts: [draft(1, 'Hello')], opened: [{ chat: 'a', parts: ['1'] }] });
  });

  it('opens the storage again after it could not be opened', async () => {
    const device = createDeviceStorage(newName());
    const open = jest.spyOn(indexedDB, 'open').mockImplementationOnce(() => { throw new Error('Blocked'); });
    await expect(device.readAll()).rejects.toThrow('Blocked');
    open.mockRestore();
    expect(await device.readAll()).toEqual({ drafts: [], unsent: [], places: [], opened: [] });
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
    await Promise.all([one, two, other].map(device => device.readAll()));
    const heard: Array<[string, DeviceNews]> = [];
    const ends = [
      one.listen(news => heard.push(['one', news])),
      two.listen(news => heard.push(['two', news])),
      other.listen(news => heard.push(['other', news])),
    ];
    await one.putDraft(draft(5, 'Hello'), nothing);
    await one.putDraft(draft(4, 'Too old'), nothing);
    await one.putUnsent(message(), revision(5));
    await one.dropUnsent('message-1');
    await waitUntil(() => heard.length === 3);
    expect(heard).toEqual([
      ['two', { draft: draft(5, 'Hello') }],
      ['two', { draft: draft(5, '') }],
      ['two', { sent: 'message-1' }],
    ]);
    ends.forEach(end => end());
  });
});
