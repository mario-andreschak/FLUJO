import { AppsStore } from '@/frontend/components/mcp/page/appsStore';
import { app } from './app';

const service = () => {
  const flujo = { apps: [app('mail'), app('search')] };
  return {
    flujo,
    loadServerConfigs: jest.fn(async () => flujo.apps),
    loadStatuses: jest.fn(async () => ({ mail: { status: 'connected' } })),
    updateServerConfig: jest.fn(async (name: string, changes: object) => {
      const data = { ...flujo.apps.find(item => item.name === name)!, ...changes };
      flujo.apps = flujo.apps.map(item => item.name === name ? data : item);
      return { success: true, data };
    }),
    restartServer: jest.fn(async () => ({ success: true })),
  };
};
const loaded = async (more: object = {}) => {
  const fake = Object.assign(service(), more);
  const store = new AppsStore(fake as never);
  await store.load();
  return { fake, store };
};
const mail = (store: AppsStore) => store.getView().apps.find(({ name }) => name === 'mail')!;

it('shows a change before FLUJO has saved it and keeps the last of several', async () => {
  const { fake, store } = await loaded();
  void store.change('mail', { folder: 'A' });
  const done = store.change('mail', { folder: 'B' });
  expect(mail(store).folder).toBe('B');
  await done;
  expect(mail(store).folder).toBe('B');
  expect(fake.flujo.apps[0].folder).toBe('B');
});

it('keeps a change FLUJO did not answer to and saves it later by itself', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockResolvedValueOnce({ error: 'Failed to fetch' } as never);
  await store.change('mail', { favorite: true });
  expect(mail(store).favorite).toBe(true);
  expect(store.getView().problems.mail.refused).toBe(false);
  await store.flush();
  expect(fake.flujo.apps[0].favorite).toBe(true);
  expect(store.getView().problems.mail).toBeUndefined();
});

it('says that only an admin may do this and does not try again on its own', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockResolvedValue({ success: false, error: 'No', hostAccessRequired: true } as never);
  const { problem } = await store.changeNow('mail', { command: 'other' } as never);
  expect(problem).toMatchObject({ refused: true, needsHostAccess: true });
  expect(mail(store)).toMatchObject({ command: 'npx' });
  await store.flush();
  expect(fake.updateServerConfig).toHaveBeenCalledTimes(1);
});

it('follows an app to the name FLUJO gave it', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockImplementationOnce(async () => {
    fake.flujo.apps = [app('post-2'), app('search')];
    return { success: true, data: app('post-2') };
  });
  expect((await store.changeNow('mail', { name: 'post' })).name).toBe('post-2');
  expect(store.getView().apps.map(({ name }) => name)).toEqual(['post-2', 'search']);
});

it('says that an app starts while it is switched on, and keeps the last known states when nobody answers', async () => {
  const { fake, store } = await loaded();
  const switching = store.change('mail', { disabled: false });
  expect(store.getView().starting.has('mail')).toBe(true);
  await switching;
  expect(store.getView().starting.size).toBe(0);
  fake.loadStatuses.mockResolvedValueOnce(undefined as never);
  await store.look();
  expect(store.getView().statuses).toEqual({ mail: { status: 'connected' } });
});

it('hears of a new name first from the answer to its own save, and then reads what others changed', async () => {
  const { fake, store } = await loaded();
  let answer!: () => void;
  fake.updateServerConfig.mockImplementationOnce(() => new Promise(resolve => {
    fake.flujo.apps = [app('post'), app('search')];
    answer = () => resolve({ success: true, data: app('post') });
  }));
  const saving = store.changeNow('mail', { name: 'post' });
  expect(await store.refresh()).toBe(false);
  expect(store.getView().apps.map(({ name }) => name)).toEqual(['mail', 'search']);
  answer();
  await saving;
  fake.flujo.apps = [...fake.flujo.apps, app('calendar')];
  expect(await store.refresh()).toBe(true);
  expect(store.getView().apps.map(({ name }) => name)).toEqual(['post', 'search', 'calendar']);
});
