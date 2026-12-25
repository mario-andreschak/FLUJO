/**
 * Live-activity model for the flow canvas (Tier 3 / live view).
 *
 * Chat's SSE consumer folds execution events into this structure; the
 * DebuggerCanvas turns it into node highlighting. Pure data + pure matcher —
 * kept in utils/shared so the matching logic is unit-testable and reusable.
 */

export type LiveNodeActivityKind = 'active' | 'resource-read' | 'resource-write';

export interface LiveActivity {
  /** nodeId → latest activity touching that node (node:enter, resource events
   *  attributed to a node). Entries decay by age in the renderer. */
  byNode: Record<string, { kind: LiveNodeActivityKind; ts: number }>;
  /** `${server} ${uri}` → latest read/write, for lighting up resource
   *  nodes the event doesn't name by node id. */
  byResource: Record<string, { kind: 'read' | 'write'; ts: number }>;
  /** Run-artifact NAME → latest read/write (run-resource URIs are id-based,
   *  so run-scope resource nodes match by name, not uri). */
  byResourceName: Record<string, { kind: 'read' | 'write'; ts: number }>;
  /** Bumped on every resource:write — lets the run-data panel refetch. */
  resourceVersion: number;
}

export const EMPTY_LIVE_ACTIVITY: LiveActivity = {
  byNode: {},
  byResource: {},
  byResourceName: {},
  resourceVersion: 0,
};

/** How long a highlight stays visible (renderer fades it over this window). */
export const LIVE_HIGHLIGHT_TTL_MS = 4000;

export function resourceActivityKey(server: string, uri: string): string {
  return `${server} ${uri}`;
}

/** Drop entries older than the TTL (called on each event application). */
export function pruneLiveActivity(activity: LiveActivity, now: number): LiveActivity {
  const prune = <T extends { ts: number }>(record: Record<string, T>): Record<string, T> => {
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(record)) {
      if (now - value.ts < LIVE_HIGHLIGHT_TTL_MS) next[key] = value;
    }
    return next;
  };
  return {
    byNode: prune(activity.byNode),
    byResource: prune(activity.byResource),
    byResourceName: prune(activity.byResourceName),
    resourceVersion: activity.resourceVersion,
  };
}
