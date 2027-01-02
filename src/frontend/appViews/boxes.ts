import { createStore } from 'zustand/vanilla';

/**
 * Every view lives in an element of its own, its box, and only this file ever moves one. A page in an iframe starts anew
 * when the iframe is moved the usual way. `moveBefore` moves it alive, as long as both places stand in the document.
 */
interface Box {
  element: HTMLDivElement;
  /** Another number whenever the browser could not move it alive, so what is in it has to begin again. */
  life: number;
  /** It stands in a place. Otherwise it waits out of sight. */
  isPlaced: boolean;
}

type Movable = Element & { moveBefore?: (node: Node, before: Node | null) => void };

export const boxes = createStore<ReadonlyMap<string, Box>>(() => new Map());

/** Where the boxes wait that stand in no place. */
let waitingRoom: HTMLElement | undefined;

/** Whether the browser moves a view without ending it. */
export const goesOnWhenMoved = (): boolean => typeof (Element.prototype as Movable).moveBefore === 'function';

function write(id: string, box: Box | undefined): void {
  const next = new Map(boxes.getState());
  if (box) next.set(id, box);
  else next.delete(id);
  boxes.setState(next, true);
}

/** Moves the box, and tells whether what is in it goes on. */
function moveTo(place: Movable, element: HTMLDivElement): boolean {
  if (place.moveBefore && place.isConnected && element.isConnected) {
    place.moveBefore(element, null);
    return true;
  }
  const hadPage = element.querySelector('iframe') !== null;
  place.append(element);
  return !hadPage;
}

/** What is in it begins again with the next time it is drawn. */
export function beginAnew(id: string): void {
  const box = boxes.getState().get(id);
  if (box) write(id, { ...box, life: box.life + 1 });
}

export function makeBox(id: string): void {
  if (boxes.getState().has(id)) return;
  const element = document.createElement('div');
  waitingRoom?.append(element);
  write(id, { element, life: 0, isPlaced: false });
}

export function dropBox(id: string): void {
  boxes.getState().get(id)?.element.remove();
  write(id, undefined);
}

/** The box comes into this place. */
export function takeBox(id: string, place: HTMLElement): void {
  const box = boxes.getState().get(id);
  if (!box) return;
  const goesOn = moveTo(place, box.element);
  box.element.removeAttribute('style');
  write(id, { ...box, isPlaced: true, life: goesOn ? box.life : box.life + 1 });
}

/** The box leaves this place, unless another one has it already. It keeps its size, so nothing in it is drawn anew. */
export function giveBoxBack(id: string, place: HTMLElement): void {
  const box = boxes.getState().get(id);
  if (!box || box.element.parentElement !== place) return;
  const { width, height } = box.element.getBoundingClientRect();
  Object.assign(box.element.style, { width: `${width}px`, height: `${height}px` });
  const goesOn = waitingRoom ? moveTo(waitingRoom, box.element) : false;
  if (!waitingRoom) box.element.remove();
  write(id, { ...box, isPlaced: false, life: goesOn ? box.life : box.life + 1 });
}

/** From now on the boxes wait here. */
export function openWaitingRoom(room: HTMLElement): () => void {
  waitingRoom = room;
  for (const { element } of boxes.getState().values()) if (!element.isConnected) room.append(element);
  return () => { waitingRoom = undefined; };
}
