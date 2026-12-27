import type { Refusal } from '@/shared/refusal';
import type { DeletedAnswer } from './trash';

export const DELETABLE_KINDS = ['agent', 'agent-with-memory', 'unfinished-agent', 'automation', 'app', 'ai'] as const;

export type DeletableKind = typeof DELETABLE_KINDS[number];

export interface ThingToDelete {
  kind: DeletableKind;
  id: string;
  name: string;
}

/** What one click deletes, however much it is. The server goes through it to its end, also when the page is closed. */
export interface Deletion {
  /** Made by the page, so asking again never deletes twice. */
  id: string;
  things: readonly ThingToDelete[];
  /** How many of them are through. */
  done: number;
  isDone: boolean;
  deleted: DeletedAnswer[];
  /** What is still there, and why. */
  kept: { id: string; reason: Refusal }[];
  /** Somebody chose Undo: everything in `deleted` comes back. */
  undo?: {
    /** How many of them are through. */
    done: number;
    isDone: boolean;
    /** Why something could not come back. */
    failed: Refusal[];
  };
}
