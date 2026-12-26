import type { Shown } from '../page/machineWords';
import type { Opened } from '../page/useMachinesAddress';
import type { MapMachineNode, MapAgentNode } from '../layout';

/** What stands at a place on the map and leads to its details. */
export interface PlaceOnMap {
  id: string;
  /** Its middle and its size, in the map's own measure. */
  x: number;
  y: number;
  r: number;
  name: string;
  shown: Shown;
  /** The state in few words, for a message that is too long for the map. */
  brief: string;
  opened: Opened;
  href: string;
  isOpen: boolean;
  /** This computer. */
  isThis?: boolean;
  /** A team above its machine has its name above it, clear of the machine. */
  isNameAbove?: boolean;
  machine?: MapMachineNode['machine'];
  /** Those who work in a team. */
  members?: MapAgentNode[];
}

export type Side = 'below' | 'above' | 'right' | 'left';

/** Where a name stands beside its place, and its room in pixels. */
export interface NameOnMap { side: Side; width: number; lines: number; says?: string }

interface Size { width: number; height: number }
interface Taken { id: string; isDot?: boolean; left: number; right: number; top: number; bottom: number }

export const NAME_LINE = 20;
/** From here on machines have their picture and teams their members. Farther away they are dots. */
export const ZOOM_WITH_PICTURES = 0.35;
const ZOOM_WITH_STATES = 0.65;
const SMALLEST_DOT = 2.5;
const SMALLEST_OWN = 16;
const PADDING = 5;
const GAP = 6;
const WIDE = 160;
const WIDEST = 260;
/** A name with its state over more lines than this stands better at another side. */
const EASY_TO_READ = 3;

export const isFarAt = (zoom: number) => zoom < ZOOM_WITH_PICTURES;

/** How large a place is on the screen. */
export const radiusAt = ({ r, isThis }: Pick<PlaceOnMap, 'r' | 'isThis'>, zoom: number) => Math.max(r * zoom, isThis ? SMALLEST_OWN : SMALLEST_DOT);

const widthOfLetter = (letter: string) => {
  if (letter > '\u2e80') return 14;
  if (/[mwMW@%]/.test(letter)) return 12.5;
  if (/[A-Z\d]/.test(letter)) return 9;
  return /[iljtfrI.,:;'’|!() ]/.test(letter) ? 5 : 7.6;
};
const widthOf = (text: string) => [...text].reduce((width, letter) => width + widthOfLetter(letter), 0);

/** The room a text needs on one line, and on two. A single long word is broken in its middle. */
function widthsOf(text: string): [one: number, two: number] {
  const words = text.split(/(?<=[\s-])/);
  const half = words.length === 1 ? widthOf(text) / 2 + widthOfLetter('m') : Infinity;
  const breaks = words.slice(1).map((_, index) => Math.max(widthOf(words.slice(0, index + 1).join('')), widthOf(words.slice(index + 1).join(''))));
  return [widthOf(text), Math.min(half, ...breaks)];
}

interface Shape { width: number; lines: number; says?: string }

/** The forms a name can have, the best first: one line, then two, and only a very long name is cut there. */
function shapesOf({ name, shown, brief }: PlaceOnMap, hasState: boolean): { withState: Shape[]; alone: Shape[] } {
  const inRoom = (shapes: Shape[]) => shapes.filter(({ width }) => width <= WIDEST).toSorted((a, b) => Number(a.width > WIDE) - Number(b.width > WIDE));
  const [one, two] = widthsOf(name);
  const names = [{ width: one, lines: 1 }, { width: Math.min(two, WIDEST), lines: 2 }];
  const says = Math.min(...widthsOf(shown.text)) > WIDE ? brief : shown.text;
  const states = hasState ? widthsOf(says) : [];
  return {
    withState: inRoom(names.flatMap(({ width, lines }) => states.map((state, index) => ({ width: Math.max(width, state), lines: lines + index + 1, says })))),
    alone: inRoom(names),
  };
}

/** Where there is not room for all: what is open, this computer, what needs a look, then machines before teams. */
const importance = ({ isOpen, isThis, shown, machine }: PlaceOnMap) => (isOpen ? 4 : isThis ? 3 : shown.state === 'failed' ? 2 : machine ? 1 : 0);

const SIDES: Side[] = ['below', 'above', 'right', 'left'];
const SIDES_OF_TEAM_ABOVE: Side[] = ['above', 'right', 'left', 'below'];

/** The edges of the view while it shows the whole map, which stands in its middle then. */
function edgesOf(places: readonly PlaceOnMap[], zoom: number, view: Size) {
  const sides = [places.map(({ x, r }) => [x - r, x + r]), places.map(({ y, r }) => [y - r, y + r])].map((spans, index) => {
    const [from, to] = [Math.min(...spans.map(([start]) => start)) * zoom, Math.max(...spans.map(([, end]) => end)) * zoom];
    const room = index === 0 ? view.width : view.height;
    return to - from > room ? [-Infinity, Infinity] : [(from + to - room) / 2, (from + to + room) / 2];
  });
  return { left: sides[0][0], right: sides[0][1], top: sides[1][0], bottom: sides[1][1] };
}

/**
 * The names that fit on the map in full. None runs into another one, over a machine or team, or out of the view of the
 * whole map; what is open and this computer always have theirs, and far away what needs a look may cover dots that do not.
 */
export function namesThatFit(places: readonly PlaceOnMap[], zoom: number, view: Size): ReadonlyMap<string, NameOnMap> {
  const edges = edgesOf(places, zoom, view);
  const rows = new Map<number, Taken[]>();
  const rowsOf = ({ top, bottom }: Taken) => {
    const first = Math.floor(top / NAME_LINE);
    return Array.from({ length: Math.floor(bottom / NAME_LINE) - first + 1 }, (_, index) => first + index);
  };
  const take = (taken: Taken) => rowsOf(taken).forEach((row) => {
    const inRow = rows.get(row);
    if (inRow) inRow.push(taken);
    else rows.set(row, [taken]);
  });
  const isFree = (own: Taken, coversDots = false) => own.left > edges.left && own.right < edges.right && own.top > edges.top && own.bottom < edges.bottom && !rowsOf(own).some((row) => rows.get(row)?.some((taken) => taken.id !== own.id && !(coversDots && taken.isDot)
    && taken.top < own.bottom && taken.bottom > own.top && taken.left < own.right + GAP && taken.right > own.left - GAP));
  for (const place of places) {
    const [x, y, r] = [place.x * zoom, place.y * zoom, radiusAt(place, zoom)];
    take({ id: place.id, isDot: isFarAt(zoom) && importance(place) < 2, left: x - r, right: x + r, top: y - r, bottom: y + r });
  }

  const names = new Map<string, NameOnMap>();
  for (const place of places.filter((place) => !isFarAt(zoom) || importance(place) > 1).toSorted((a, b) => importance(b) - importance(a))) {
    const [x, y, r] = [place.x * zoom, place.y * zoom, radiusAt(place, zoom)];
    const boxAt = (side: Side, { width: inner, lines }: Shape): Taken => {
      const [width, height] = [inner + PADDING * 2, lines * NAME_LINE + PADDING * 2];
      const left = side === 'right' ? x + r : side === 'left' ? x - r - width : x - width / 2;
      const top = side === 'below' ? y + r : side === 'above' ? y - r - height : y - height / 2;
      return { id: place.id, left, right: left + width, top, bottom: top + height };
    };
    const { withState, alone } = shapesOf(place, place.isOpen || zoom >= ZOOM_WITH_STATES);
    const sides = place.isNameAbove ? SIDES_OF_TEAM_ABOVE : SIDES;
    const forms = [withState, alone].flatMap((shapes) => sides.flatMap((side) => shapes.map((shape) => ({ side, shape }))).toSorted((a, b) => Number(a.shape.lines > EASY_TO_READ) - Number(b.shape.lines > EASY_TO_READ)));
    const found = forms.find(({ side, shape }) => isFree(boxAt(side, shape)))
      ?? (importance(place) > 2 ? forms[0] : forms.find(({ side, shape }) => isFree(boxAt(side, shape), importance(place) > 1)));
    if (!found) continue;
    const { side, shape } = found;
    take(boxAt(side, shape));
    names.set(place.id, { ...shape, side, width: shape.width + PADDING * 2 });
  }
  return names;
}
