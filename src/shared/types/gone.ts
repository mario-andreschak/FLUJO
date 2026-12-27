/** What a chat, an automation, an agent or a link can name although it is not here any more. */
export const GONE_KINDS = ['ai', 'agent', 'memory', 'app', 'automation', 'machine'] as const;
export type GoneKind = (typeof GONE_KINDS)[number];

export interface GoneThing {
  kind: GoneKind;
  id: string;
  /** How it was called last. Empty when nobody knows. */
  name: string;
  /** Brings it back. Without it "Recently deleted" does not have it any more. */
  trashId?: string;
  deletedAt?: number;
  /** Until when it can be brought back. */
  keptUntil?: number;
  /** How many automations rest until it is back. */
  restingAutomations?: number;
}

/** A deleted workspace, for a window that is still open in it. */
export type GoneWorkspace = Pick<GoneThing, 'name' | 'trashId' | 'keptUntil'>;

/** Of a chat or an automation: with what it goes on meanwhile. Without it nobody answers until somebody else is chosen or it is back. */
export interface MissingInChat extends GoneThing {
  goesOnWith?:
    | { kind: 'ai'; name: string }
    /** Its own copy of the agent. */
    | { kind: 'copy' }
    /** An app: the rest of the work goes on. */
    | { kind: 'without' };
}
