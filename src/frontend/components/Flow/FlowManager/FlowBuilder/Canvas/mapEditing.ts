import { createContext } from 'react';
import type { Point } from '../CustomEdges/orthogonalPath';

export type Side = 'top' | 'right' | 'bottom' | 'left';

export interface StepText {
  name: string;
  about?: string;
  /** What a person must still do so that the step works. */
  problem?: string;
}

/** Where a try is now. */
export interface AtWork {
  step: string;
  /** It asks the person something there. */
  waitsForPerson: boolean;
}

/** What the map of an open agent knows and can do. A picture of an agent has none of it. */
export interface MapEditing {
  textOf: (stepId: string) => StepText | undefined;
  atWork?: AtWork;
  canAddFrom: (stepId: string) => boolean;
  addFrom: (origin: { nodeId: string; handleId: string }, side: Side, at: Point) => void;
  /** `null` lets the connection find its own way again. Missing for somebody who may only look. */
  bend?: (edgeId: string, points: Point[] | null) => void;
}

export const MapEditingContext = createContext<MapEditing | null>(null);
