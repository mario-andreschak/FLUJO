import { WorkPlaces } from '@/utils/workPlaces';
import { nextTurn } from '../helpers/waitFor';

/** Asks for a place and notes when it is given. */
function ask(places: WorkPlaces, name: string, entered: string[], signal?: AbortSignal) {
  return places.take(signal).then(giveBack => { entered.push(name); return giveBack; });
}

it('lets waiting work in as places are given back, oldest first', async () => {
  const places = new WorkPlaces(() => 2);
  const entered: string[] = [];
  const asked = ['a', 'b', 'c', 'd', 'e'].map(name => ask(places, name, entered));
  await nextTurn();
  expect(entered).toEqual(['a', 'b']);
  const giveBackFirst = await asked[0];
  giveBackFirst();
  giveBackFirst();
  await nextTurn();
  expect(entered).toEqual(['a', 'b', 'c']);
  (await asked[1])();
  (await asked[2])();
  await nextTurn();
  expect(entered).toEqual(['a', 'b', 'c', 'd', 'e']);
});

it('uses every place at once when the machine has more of them than before', async () => {
  let capacity = 1;
  const places = new WorkPlaces(() => capacity);
  const entered: string[] = [];
  const asked = ['a', 'b', 'c', 'd'].map(name => ask(places, name, entered));
  const giveBack = await asked[0];
  capacity = 3;
  giveBack();
  await nextTurn();
  expect(entered).toEqual(['a', 'b', 'c', 'd']);
});

it('ends a wait with its signal and leaves the place to the others', async () => {
  const places = new WorkPlaces(() => 1);
  const entered: string[] = [];
  const stopped = new AbortController();
  const giveBack = await ask(places, 'a', entered);
  const leaving = ask(places, 'b', entered, stopped.signal);
  const staying = ask(places, 'c', entered);
  stopped.abort(new Error('the run ended'));
  await expect(leaving).rejects.toThrow('the run ended');
  await expect(places.take(stopped.signal)).rejects.toThrow('the run ended');
  giveBack();
  (await staying)();
  expect(entered).toEqual(['a', 'c']);
  (await ask(places, 'd', entered))();
});
