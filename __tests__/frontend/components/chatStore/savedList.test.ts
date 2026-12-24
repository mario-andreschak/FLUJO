import { createDeviceStorage, type SavedList } from '@/frontend/chat/store/deviceStorage';

const list: SavedList = {
  rows: [{ id: 'a', title: 'A', flowId: null, createdAt: 1, updatedAt: 1 }],
  total: 5,
};

afterEach(() => {
  jest.restoreAllMocks();
  window.localStorage.clear();
});

describe('the list this device keeps for the next visit', () => {
  it('is there at once after a reload, for its own workspace only, until it is taken away', () => {
    createDeviceStorage('one').putList(list);
    expect(createDeviceStorage('one').readList()).toEqual(list);
    expect(createDeviceStorage('two').readList()).toBeUndefined();
    createDeviceStorage('one').putList(undefined);
    expect(createDeviceStorage('one').readList()).toBeUndefined();
  });

  it('is not kept where several people sign in, because the next visit may be of somebody else', async () => {
    const answerAs = (session: object) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => session })) as jest.Mock; };
    const visit = async () => {
      const device = createDeviceStorage();
      await device.readAll().catch(() => undefined);
      device.putList(list);
    };
    answerAs({ mode: 'off', user: null });
    await visit();
    expect(createDeviceStorage().readList()).toEqual(list);
    answerAs({ mode: 'on', user: { id: 'ada' } });
    await visit();
    expect(createDeviceStorage().readList()).toBeUndefined();
  });

  it('is only missing when the browser cannot keep it or has something else there', () => {
    const device = createDeviceStorage('one');
    device.putList(list);
    window.localStorage.setItem(window.localStorage.key(0)!, '{"rows":[');
    expect(device.readList()).toBeUndefined();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('The disk is full.'); });
    expect(() => device.putList(list)).not.toThrow();
  });
});
