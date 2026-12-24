import type { MachineNode, TeamNode } from './nodes';

export type PlaceNode = MachineNode | TeamNode;

/** What a name or a circle takes up, in pixels. */
interface Taken { x: number; half: number; top: number; bottom: number }

const LINE = 20;
const PADDING = 4;
const GAP = 6;
/** Less of a name says nothing. */
const NARROWEST = 64;
const EASY_TO_READ = 120;
const ZOOM_WITH_STATES = 0.65;
const ZOOM_WITH_TEAMS = 0.6;

const widthOf = (text: string) => [...text].reduce((width, letter) => width + (letter > '\u2e80' ? 14 : 8), PADDING * 2);

export const showsState = (isOpen: boolean, zoom: number) => isOpen || zoom >= ZOOM_WITH_STATES;

/** Where there is not room for all: what is open, which always has its name, this computer, then what needs a look. */
const importance = ({ data }: PlaceNode) => (data.isOpen ? 3 : data.isThis ? 2 : data.shown.state === 'failed' ? 1 : 0);

/** The names that fit on the map, and the room of each: no name runs into another one, or over a machine or team. */
export function namesThatFit(nodes: readonly PlaceNode[], zoom: number): ReadonlyMap<string, Taken> {
  const rows = new Map<number, Taken[]>();
  const rowsOf = ({ top, bottom }: Pick<Taken, 'top' | 'bottom'>) => {
    const first = Math.floor(top / LINE);
    return Array.from({ length: Math.floor(bottom / LINE) - first + 1 }, (_, index) => first + index);
  };
  const take = (taken: Taken) => rowsOf(taken).forEach((row) => rows.set(row, [...(rows.get(row) ?? []), taken]));
  const middleOf = ({ position, width = 0 }: PlaceNode) => ({ x: position.x * zoom, y: position.y * zoom, r: (width / 2) * zoom });
  for (const node of nodes) {
    const { x, y, r } = middleOf(node);
    take({ x, half: r, top: y - r, bottom: y + r });
  }

  const names = new Map<string, Taken>();
  const wanted = nodes.filter(({ type, data }) => data.isOpen || data.nameRoom * zoom >= NARROWEST && (type === 'machine' || zoom >= ZOOM_WITH_TEAMS));
  for (const node of wanted.toSorted((a, b) => importance(b) - importance(a))) {
    const { name, shown, isOpen, isNameAbove, nameRoom } = node.data;
    const { x, y, r } = middleOf(node);
    const hasState = showsState(isOpen, zoom);
    const height = LINE * (hasState ? 2 : 1) + PADDING * 2;
    const top = isNameAbove ? y - r - height : y + r;
    const bottom = top + height;
    const beside = new Set(rowsOf({ top, bottom }).flatMap((row) => rows.get(row) ?? []).filter((taken) => taken.top < bottom && taken.bottom > top));
    const free = 2 * Math.min(...[...beside].map((taken) => Math.abs(taken.x - x) - taken.half - GAP));
    const whole = Math.max(widthOf(name), hasState ? widthOf(shown.text) : 0);
    const fitting = Math.min(whole, nameRoom * zoom, free);
    const width = isOpen ? Math.max(fitting, Math.min(whole, EASY_TO_READ)) : fitting;
    if (width < Math.min(whole, NARROWEST)) continue;
    const taken = { x, half: width / 2, top, bottom };
    names.set(node.id, taken);
    take(taken);
  }
  return names;
}
