import { NEW_CHAT, uploadedShare } from '@/frontend/chat/store';
import { aWhile, openWindow, settle } from '../../chat/chatWindow';
import { StandInDevice, standInSetup, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const plan = () => new File(['bytes'], 'plan.pdf', { type: 'application/pdf' });

async function chatWindow(device?: StandInDevice) {
  const server = new StandInServer();
  server.addChat({ id: 'a' });
  return { server, page: await openWindow(server, { chat: 'a', device }) };
}

describe('files in the box', () => {
  it('go to the server at once, show how far they are, and are written to this device once', async () => {
    const { server, page } = await chatWindow();
    page.network.held = [];
    const [file] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    expect(page.state().uploads.get(file.id)).toEqual({ share: 0.5 });
    page.network.release();
    await settle();
    expect(page.state().uploads.size).toBe(0);
    expect(server.uploadedFiles()).toEqual(['plan.pdf']);
    expect(page.state().drafts.get('a')?.files).toEqual([
      { ...file, reference: expect.objectContaining({ id: file.id, name: 'plan.pdf' }) },
    ]);
    for (const text of ['a', 'ab', 'abc']) {
      page.store.changeDraft('a', { text });
      await settle();
    }
    expect(page.device.writtenFiles).toEqual([file.id]);
    expect((await page.store.readDraftFile(file.id))?.size).toBe(5);
  });

  it('can be taken back at any time, and nothing of them stays', async () => {
    const { server, page } = await chatWindow();
    page.network.held = [];
    const [first] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    page.store.removeDraftFile('a', first.id);
    page.network.release();
    await settle();
    expect(server.uploadedFiles()).toEqual([]);
    const [second] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    page.store.removeDraftFile('a', second.id);
    await settle();
    expect(page.state().drafts.size).toBe(0);
    expect(page.state().uploads.size).toBe(0);
    expect(page.device.files.size).toBe(0);
  });

  it('leave lines to the server free for everything else, and all arrive', async () => {
    const { server, page } = await chatWindow();
    page.network.held = [];
    page.store.addDraftFiles('a', Array.from({ length: 30 }, (_, index) => new File(['x'], `${index}.txt`)));
    await settle();
    expect(page.network.count('uploadFile')).toBeLessThan(6);
    page.network.release();
    await settle();
    expect(server.uploadedFiles()).toHaveLength(30);
    expect(page.state().drafts.get('a')?.files.every(file => file.reference)).toBe(true);
  });

  it('go on after a reload in the middle of an upload', async () => {
    const { server, page: before } = await chatWindow();
    before.network.offline = true;
    before.store.addDraftFiles('a', [plan()]);
    await settle();
    before.stop();
    const after = await openWindow(server, { chat: 'a', device: before.device });
    await settle();
    expect(server.uploadedFiles()).toEqual(['plan.pdf']);
    expect(after.state().drafts.get('a')?.files[0].reference).toBeDefined();
  });

  it('wait for the connection, say so, and arrive once', async () => {
    const { server, page } = await chatWindow();
    page.network.offline = true;
    const [file] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    expect(page.state().uploads.get(file.id)?.problem?.key).toBe('chat.file.notYetUploaded');
    page.network.offline = false;
    page.network.loseNextAnswer('uploadFile');
    await settle(aWhile);
    expect(server.uploadedFiles()).toEqual(['plan.pdf']);
    expect(page.state().uploads.size).toBe(0);
  });

  it('that the server does not take say so and can be tried again', async () => {
    const { server, page } = await chatWindow();
    page.network.refuseNext('uploadFile', 507, 'The disk is full');
    const [file] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    expect(page.state().uploads.get(file.id)).toEqual({
      share: 0, failed: true, problem: { key: 'chat.file.refused', detail: 'The disk is full' },
    });
    page.store.uploadDraftFileAgain('a', file.id);
    await settle();
    expect(server.uploadedFiles()).toEqual(['plan.pdf']);
    expect(page.state().uploads.size).toBe(0);
  });

  it('whose bytes this device lost say so instead of waiting for ever', async () => {
    const { server, page: before } = await chatWindow();
    before.network.offline = true;
    const [file] = before.store.addDraftFiles('a', [plan()]);
    await settle();
    before.stop();
    before.device.files.clear();
    const after = await openWindow(server, { chat: 'a', device: before.device });
    expect(after.state().uploads.get(file.id)).toMatchObject({ failed: true, problem: { key: 'chat.file.lost' } });
  });

  it.each([
    ['go to the server as they were', true],
    ['have to be added again when this device has no copy', false],
  ])('that changed on the disk since %s', async (_name, hasCopy) => {
    const { server, page } = await chatWindow();
    page.network.offline = true;
    const log = plan();
    const [file] = page.store.addDraftFiles('a', [log]);
    const copy = plan();
    if (hasCopy) page.device.files.set(file.id, copy);
    log.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('It changed.', 'NotReadableError')) }) as unknown as Blob;
    await settle();
    if (!hasCopy) page.device.files.clear();
    expect(await page.store.readDraftFile(file.id)).toBe(hasCopy ? copy : undefined);
    page.network.offline = false;
    await settle(aWhile);
    expect(server.uploadedFiles()).toEqual(hasCopy ? ['plan.pdf'] : []);
    expect(page.state().uploads.get(file.id)?.problem?.key).toBe(hasCopy ? undefined : 'chat.file.lost');
  });
});

describe('a message with files', () => {
  it('leaves the box at once and goes out when its files have arrived', async () => {
    const { server, page } = await chatWindow();
    const files = page.store.addDraftFiles('a', [plan()]);
    page.network.held = [];
    page.store.send('a', { text: 'Look', files, when: 'now' });
    page.store.send('a', { text: 'And this', when: 'now' });
    await settle();
    expect(page.state().drafts.has('a')).toBe(false);
    expect(page.own()).toEqual([['Look', 'sending'], ['And this', 'sending']]);
    const [message] = page.content()!.outbox;
    expect(uploadedShare(message, page.state().uploads)).toBe(0.5);
    expect(page.network.count('sendMessage')).toBe(0);
    page.network.release();
    await settle();
    expect(server.talk('a').messages.map(({ content, media }) => [content, media?.length])).toEqual([
      ['Look', 1], ['And this', undefined],
    ]);
    expect(page.device.files.size).toBe(0);
    expect(page.device.unsent.size).toBe(0);
  });

  it('retries a stuck upload when the connection comes back', async () => {
    const { server, page } = await chatWindow();
    page.network.held = [];
    const files = page.store.addDraftFiles('a', [plan()]);
    page.store.send('a', { text: 'Look', files, when: 'now' });
    await settle();

    server.restart();
    await settle(aWhile);

    expect(page.network.count('uploadFile')).toBe(2);
    page.network.release();
    await settle();
    expect(server.talk('a').messages.map(({ content }) => content)).toEqual(['Look']);
  });

  it('that starts a chat takes them along, also after a reload', async () => {
    const server = new StandInServer();
    const before = await openWindow(server);
    const files = before.store.addDraftFiles(NEW_CHAT, [plan()]);
    before.network.offline = true;
    const chat = before.store.startChat({ text: 'Look', files, setup: standInSetup });
    await settle();
    before.stop();
    const after = await openWindow(server, { chat, device: before.device });
    await settle(aWhile);
    expect(server.talk(chat).messages[0].media).toHaveLength(1);
    expect(after.own()).toEqual([]);
    expect(after.device.files.size).toBe(0);
  });

  it('sent before this device had written the file goes out after a reload', async () => {
    const { server, page: before } = await chatWindow();
    before.network.offline = true;
    const first = before.store.addDraftFiles('a', [plan()]);
    const second = before.store.addDraftFiles('a', [plan()]);
    before.store.send('a', { text: 'Look', files: [...first, ...second], when: 'now' });
    await settle();
    before.stop();
    await openWindow(server, { chat: 'a', device: before.device });
    await settle(aWhile);
    expect(server.talk('a').messages[0].media).toHaveLength(2);
  });

  it('keeps its file when its chat is deleted and comes back', async () => {
    const { server, page: before } = await chatWindow();
    before.network.refuseNext('uploadFile', 507);
    const files = before.store.addDraftFiles('a', [plan()]);
    before.store.send('a', { text: 'Look', files, when: 'now' });
    await settle();
    before.stop();
    const page = await openWindow(server, { chat: 'a', device: before.device });
    await page.store.deleteChats(['a']);
    expect(page.device.files.size).toBe(0);
    await page.store.restoreChats(['a']);
    await settle();
    expect(page.device.files.size).toBe(1);
    await page.store.tryAgain('a', page.content()!.outbox[0].clientId);
    await settle();
    expect(server.talk('a').messages[0].media).toHaveLength(1);
    expect(page.device.files.size).toBe(0);
  });

  it('says that a file is missing, and brings text and files back into the box', async () => {
    const { server, page } = await chatWindow();
    page.network.refuseNext('uploadFile', 507, 'The disk is full');
    const files = page.store.addDraftFiles('a', [plan()]);
    page.store.send('a', { text: 'Look', files, when: 'now' });
    await settle();
    const [message] = page.content()!.outbox;
    expect(message).toMatchObject({
      state: 'failed', problem: { key: 'chat.page.fileOfMessageMissing', detail: 'The disk is full' },
    });
    await page.store.editMessage('a', message.clientId);
    await settle();
    expect(page.own()).toEqual([]);
    expect(page.state().drafts.get('a')).toMatchObject({ text: 'Look', files: [{ name: 'plan.pdf', reference: {} }] });
    expect(server.uploadedFiles()).toEqual(['plan.pdf']);
    expect(page.device.files.size).toBe(1);
  });

  it('can be tried again', async () => {
    const { server, page } = await chatWindow();
    page.network.refuseNext('uploadFile', 507);
    const files = page.store.addDraftFiles('a', [plan()]);
    page.store.send('a', { text: 'Look', files, when: 'now' });
    await settle();
    await page.store.tryAgain('a', page.content()!.outbox[0].clientId);
    await settle();
    expect(server.talk('a').messages).toHaveLength(1);
    expect(page.own()).toEqual([]);
  });

  it('that the server has thrown away meanwhile are brought again with "Try again"', async () => {
    const { server, page } = await chatWindow();
    const [{ id }] = page.store.addDraftFiles('a', [plan()]);
    await settle();
    server.forgetFile(id);
    page.store.send('a', { text: 'Look', files: page.state().drafts.get('a')!.files, when: 'now' });
    await settle();
    expect(page.own()).toEqual([['Look', 'failed']]);
    await page.store.tryAgain('a', page.content()!.outbox[0].clientId);
    await settle();
    expect(server.talk('a').messages[0].media).toHaveLength(1);
  });

  it('taken out while its files are on their way is gone everywhere once nobody wants to undo it', async () => {
    const { server, page } = await chatWindow();
    page.network.held = [];
    const files = page.store.addDraftFiles('a', [plan()]);
    page.store.send('a', { text: 'Look', files, when: 'now' });
    await settle();
    const removing = page.store.removeMessage('a', page.content()!.outbox[0].clientId);
    page.store.letUndoGo([...page.state().undos.keys()][0]);
    page.network.release();
    await removing;
    await settle(aWhile);
    expect(server.uploadedFiles()).toEqual([]);
    expect(server.talk('a').messages).toEqual([]);
    expect(page.device.files.size).toBe(0);
    expect(page.state().uploads.size).toBe(0);
  });
});
