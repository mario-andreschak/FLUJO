import { AppsStore } from '@/frontend/components/mcp/page/appsStore';
import { app } from './app';

const service = () => {
  const flujo = { apps: [app('mail'), app('search')] };
  return {
    flujo,
    loadServerConfigs: jest.fn(async () => flujo.apps),
    loadStatuses: jest.fn(async () => ({ mail: { status: 'connected' } })),
    loadUsage: jest.fn(async () => ({ mail: [{ kind: 'flow', id: 'a', name: 'Desk' }] })),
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
  await store.loadAll();
  return { fake, store };
};
const names = (store: AppsStore) => store.getView().items.map(({ name }) => name);
const find = (store: AppsStore, wanted = 'mail') => store.getView().items.find(({ name }) => name === wanted)!;
const refusal = { success: false, error: 'No', isRefused: true, isGone: false, hostAccessRequired: false };
const silence = { ...refusal, error: '', isRefused: false };

it('shows a change before FLUJO has saved it and keeps the last of several', async () => {
  const { fake, store } = await loaded();
  store.change('mail', { folder: 'A' });
  store.change('mail', { folder: 'B' });
  expect(find(store).folder).toBe('B');
  await store.flush();
  expect(find(store).folder).toBe('B');
  expect(fake.updateServerConfig.mock.calls).toEqual([['mail', { folder: 'B' }]]);
});

it('keeps a change FLUJO did not answer to and saves it later by itself', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockResolvedValueOnce(silence as never);
  store.change('mail', { favorite: true });
  await store.flush();
  expect(find(store).favorite).toBe(true);
  expect(store.getView().problems.mail.refused).toBe(false);
  await store.flush();
  expect(fake.flujo.apps[0].favorite).toBe(true);
  expect(store.getView().problems.mail).toBeUndefined();
});

it('shows a refused app as it is, and keeps the change until the person tries again or lets go', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockResolvedValueOnce({ ...refusal, hostAccessRequired: true } as never);
  store.change('mail', { disabled: true });
  await store.flush();
  expect(find(store).disabled).toBe(false);
  expect(store.getView().problems.mail).toEqual({ message: 'No', refused: true, needsHostAccess: true });
  await store.flush();
  expect(fake.updateServerConfig).toHaveBeenCalledTimes(1);

  await store.saveRefusedAgain();
  expect(fake.flujo.apps[0].disabled).toBe(true);
  expect(store.getView().problems).toEqual({});

  fake.updateServerConfig.mockResolvedValueOnce(refusal as never);
  store.change('search', { disabled: true });
  await store.flush();
  store.forgetRefused();
  expect(store.getView().problems).toEqual({});
  await store.saveRefusedAgain();
  expect(fake.updateServerConfig).toHaveBeenCalledTimes(3);
});

it('answers a form with the reason and changes nothing', async () => {
  const { fake, store } = await loaded();
  fake.updateServerConfig.mockResolvedValueOnce(refusal as never);
  expect(await store.saveTogether('mail', { command: 'other' } as never)).toMatchObject({ id: 'mail', problem: { message: 'No', refused: true } });
  expect(find(store)).toMatchObject({ command: 'npx' });
});

it('says which app was deleted somewhere else', async () => {
  const { fake, store } = await loaded();
  fake.flujo.apps = [app('search')];
  fake.updateServerConfig.mockResolvedValueOnce({ ...refusal, isGone: true } as never);
  store.change('mail', { favorite: true });
  await store.flush();
  expect(store.getView().gone?.name).toBe('mail');
  expect(names(store)).toEqual(['search']);
  expect(store.getView().problems).toEqual({});
});

it('follows an app to the name FLUJO gave it, with its state, who uses it and what still waits', async () => {
  const { fake, store } = await loaded();
  await store.readUsage();
  let answer!: () => void;
  fake.updateServerConfig.mockImplementationOnce(() => new Promise(resolve => {
    answer = () => {
      fake.flujo.apps = [app('post-2'), app('search')];
      resolve({ success: true, data: app('post-2') });
    };
  }));
  const renaming = store.saveTogether('mail', { name: 'post' });
  store.change('mail', { folder: 'Work' });
  answer();
  expect(await renaming).toEqual({ id: 'post-2' });
  expect(names(store)).toEqual(['post-2', 'search']);
  expect(store.getView().statuses['post-2']).toEqual({ status: 'connected' });
  expect(store.getView().usage?.['post-2']).toHaveLength(1);
  await store.flush();
  expect(fake.flujo.apps[0]).toMatchObject({ name: 'post-2', folder: 'Work' });
});

it('saves under the new name what is saved, switched or restarted while an app gets it', async () => {
  const { fake, store } = await loaded();
  const save = fake.updateServerConfig.getMockImplementation()!;
  let answer!: () => void;
  fake.updateServerConfig.mockImplementation(async (name: string, changes: { name?: string }) => {
    if (!fake.flujo.apps.some(item => item.name === name)) return { ...refusal, isGone: true } as never;
    const saved = await save(name, changes);
    if (changes.name) await new Promise<void>(resolve => { answer = resolve; });
    return saved;
  });
  const renaming = store.saveTogether('mail', { name: 'post' });
  store.change('mail', { favorite: true });
  const all = Promise.all([renaming, store.flush(), store.saveTogether('mail', { env: { KEY: 'us' } } as never), store.restart('mail'), store.nameOnceSaved('mail')]);
  while (!answer) await Promise.resolve();
  answer();
  expect((await all).at(-1)).toBe('post');
  expect(fake.flujo.apps[0]).toMatchObject({ name: 'post', favorite: true, env: { KEY: 'us' } });
  expect(fake.restartServer.mock.calls).toEqual([['post']]);
  expect(store.getView().gone).toBeUndefined();
  expect(store.getView().problems).toEqual({});
});

it('says that an app starts while it is switched on, and keeps the last known states when nobody answers', async () => {
  const { fake, store } = await loaded();
  store.change('mail', { disabled: false });
  const switching = store.flush();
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
  const saving = store.saveTogether('mail', { name: 'post' });
  expect(await store.refresh()).toBe(false);
  expect(names(store)).toEqual(['mail', 'search']);
  answer();
  await saving;
  fake.flujo.apps = [...fake.flujo.apps, app('calendar')];
  expect(await store.refresh()).toBe(true);
  expect(names(store)).toEqual(['post', 'search', 'calendar']);
});

describe('an update', () => {
  const started = async () => {
    const { fake, store } = await loaded();
    let finish!: (error?: Error) => void;
    const steps = jest.fn(({ report, write }: Parameters<Parameters<AppsStore['run']>[2]>[0]) => new Promise<void>((resolve, reject) => {
      report({ step: 'install' });
      write('one ');
      finish = error => {
        write('two');
        if (error) reject(error);
        else resolve();
      };
    }));
    const running = store.run('mail', 'update', steps);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    return { fake, store, steps, running, finish: (error?: Error) => { finish(error); return running; } };
  };

  it('stops the app meanwhile, follows it to a new name, and starts it again', async () => {
    const { fake, store, steps, finish } = await started();
    expect(steps).toHaveBeenCalledTimes(1);
    expect(find(store).disabled).toBe(true);
    void store.run('mail', 'install', steps);
    expect(steps).toHaveBeenCalledTimes(1);
    await store.saveTogether('mail', { name: 'post' });
    expect(store.getView().jobs.post).toMatchObject({ kind: 'update', step: 'install', output: 'one ' });
    await finish();
    expect(store.getView().jobs).toEqual({ post: { kind: 'update', step: undefined, output: 'one two', isDone: true } });
    expect(fake.flujo.apps[0]).toMatchObject({ name: 'post', disabled: false });
  });

  it('starts the app again and says why when a step fails', async () => {
    const { fake, store, finish } = await started();
    await finish(new Error('npm ERR!'));
    expect(store.getView().jobs.mail).toMatchObject({ failed: 'npm ERR!', step: undefined });
    expect(store.getView().jobs.mail.isDone).toBeUndefined();
    expect(fake.flujo.apps[0].disabled).toBe(false);
  });
});
