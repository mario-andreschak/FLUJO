/**
 * Tests for the live lane-row reducer (issues #157 and #1749).
 *
 * Pins the lane-state contract the Chat SSE consumer relies on: pending
 * pre-creation from laneCount, row lifecycle from depth-1 subflow boundaries,
 * activity-only updates for everything else (including the nested-lane guard:
 * subflow:* at depth ≥ 2 carries the PARENT's lane fields by construction and
 * must never create or terminate rows), one row per lane of each queue
 * (`laneRun`), the switch to the next queue once the previous one finished,
 * and reference-stability (no spurious re-renders).
 */

import { applyLaneEvent, EMPTY_LIVE_LANES, laneKey, laneList, hasLanes, LiveLanes } from '@/utils/shared/liveLanes';
import type { ExecutionEvent } from '@/shared/types/execution/events';

const NOW = 1_000;
const QUEUE = 'queue-a';

function ev(partial: Record<string, unknown>): ExecutionEvent {
  return {
    conversationId: 'conv-parent',
    seq: 1,
    timestamp: NOW,
    laneRun: QUEUE,
    ...partial,
  } as unknown as ExecutionEvent;
}

const row = (lanes: LiveLanes, index: number, run: string = QUEUE) => lanes.byKey[laneKey(run, index)];

const laneStart = (index: number, count: number, extra: Record<string, unknown> = {}) =>
  ev({
    type: 'subflow:start',
    depth: 1,
    laneIndex: index,
    laneCount: count,
    subflowId: 'child-flow',
    subflowName: 'worker',
    node: { nodeId: 'fanout-node' },
    laneTitle: `Brief ${index}`,
    laneConversationId: `lane-conv-${index}`,
    ...extra,
  });

const laneDone = (index: number, count: number, status: 'completed' | 'error', extra: Record<string, unknown> = {}) =>
  ev({
    type: 'subflow:done',
    depth: 1,
    laneIndex: index,
    laneCount: count,
    subflowId: 'child-flow',
    status,
    node: { nodeId: 'fanout-node' },
    laneTitle: `Brief ${index}`,
    laneConversationId: `lane-conv-${index}`,
    ...extra,
  });

describe('applyLaneEvent (issue #157)', () => {
  it('pre-creates pending rows for the whole pool from the first lane event', () => {
    const lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 3), NOW);
    const rows = laneList(lanes);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ laneIndex: 0, status: 'running', label: 'Brief 0', laneConversationId: 'lane-conv-0' });
    expect(rows[1].status).toBe('pending');
    expect(rows[2].status).toBe('pending');
  });

  it('subflow:done sets terminal status and clears activity', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 2), NOW);
    lanes = applyLaneEvent(lanes, laneDone(0, 2, 'error'), NOW + 1);
    expect(row(lanes, 0).status).toBe('error');
    expect(row(lanes, 0).activity).toBeUndefined();
  });

  it('subflow:done backfills label and conversation id for a late-joining client that missed start', () => {
    const lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneDone(1, 2, 'completed'), NOW);
    expect(row(lanes, 1)).toMatchObject({
      status: 'completed',
      label: 'Brief 1',
      laneConversationId: 'lane-conv-1',
    });
    // The rest of the pool is still visible as pending.
    expect(row(lanes, 0).status).toBe('pending');
  });

  it('activity events update the owning lane and promote pending to running', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 2), NOW);
    lanes = applyLaneEvent(
      lanes,
      ev({ type: 'tool:call', laneIndex: 1, laneCount: 2, toolCallId: 't1', name: 'search' }),
      NOW + 1,
    );
    expect(row(lanes, 1)).toMatchObject({ status: 'running', activity: 'search' });
    lanes = applyLaneEvent(
      lanes,
      ev({ type: 'node:enter', laneIndex: 0, laneCount: 2, node: { nodeId: 'n1', nodeName: 'Research' } }),
      NOW + 2,
    );
    expect(row(lanes, 0).activity).toBe('Research');
    expect(row(lanes, 0).label).toBe('Brief 0'); // label untouched by activity
  });

  it('nested guard: subflow:* at depth ≥ 2 (grandchild lanes carry the parent lane fields) only animates activity', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 2), NOW);
    // Grandchild fan-out inside lane 0: arrives at depth 2 stamped with the
    // PARENT's lane fields (wrapper-composition overwrite). Also pins the
    // accepted limitation for a fan-out wrapped in a single-child subflow.
    lanes = applyLaneEvent(
      lanes,
      ev({
        type: 'subflow:start',
        depth: 2,
        laneIndex: 0,
        laneCount: 2,
        subflowId: 'grandchild',
        subflowName: 'inner',
        node: { nodeId: 'inner-fanout-node' },
        laneTitle: 'Inner brief',
      }),
      NOW + 1,
    );
    expect(row(lanes, 0)).toMatchObject({ status: 'running', label: 'Brief 0', activity: '↳ inner' });
    expect(laneList(lanes)).toHaveLength(2); // no new rows, no queue switch

    // A grandchild's subflow:done must not terminate the parent lane's row.
    lanes = applyLaneEvent(
      lanes,
      ev({ type: 'subflow:done', depth: 2, laneIndex: 0, laneCount: 2, subflowId: 'grandchild', status: 'error' }),
      NOW + 2,
    );
    expect(row(lanes, 0).status).toBe('running');
  });

  it('queue switch: a queue that starts after the previous one finished replaces its rows', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 3), NOW);
    for (const index of [0, 1, 2]) lanes = applyLaneEvent(lanes, laneDone(index, 3, 'completed'), NOW + 1);
    lanes = applyLaneEvent(
      lanes,
      laneStart(0, 2, { laneRun: 'queue-b', node: { nodeId: 'second-fanout-node' }, laneTitle: 'Second 0' }),
      NOW + 2,
    );
    const rows = laneList(lanes);
    expect(rows).toHaveLength(2); // finished 3-lane block dropped wholesale
    expect(rows[0]).toMatchObject({ label: 'Second 0', status: 'running', laneRun: 'queue-b' });
    expect(rows[1].status).toBe('pending');
  });

  it('terminal rows stay terminal under straggler activity', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 1), NOW);
    lanes = applyLaneEvent(lanes, laneDone(0, 1, 'completed'), NOW + 1);
    const after = applyLaneEvent(
      lanes,
      ev({ type: 'tool:call', laneIndex: 0, laneCount: 1, toolCallId: 't', name: 'late' }),
      NOW + 2,
    );
    expect(after).toBe(lanes); // same reference: nothing applied
    expect(row(after, 0).status).toBe('completed');
  });

  it('returns prev unchanged for events with no lane or no activity signal', () => {
    const seeded = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 2), NOW);
    // Non-lane event.
    expect(applyLaneEvent(seeded, ev({ type: 'node:enter', node: { nodeId: 'x' } }), NOW + 1)).toBe(seeded);
    // Lane event with no activity derivation (streaming deltas).
    expect(
      applyLaneEvent(seeded, ev({ type: 'model:delta', laneIndex: 0, laneCount: 2, messageId: 'draft-1', delta: 'x' }), NOW + 1),
    ).toBe(seeded);
    // Same activity twice → same reference.
    const a = applyLaneEvent(
      seeded,
      ev({ type: 'tool:call', laneIndex: 0, laneCount: 2, toolCallId: 't', name: 'grep' }),
      NOW + 1,
    );
    const b = applyLaneEvent(
      a,
      ev({ type: 'tool:call', laneIndex: 0, laneCount: 2, toolCallId: 't2', name: 'grep' }),
      NOW + 2,
    );
    expect(b).toBe(a);
  });

  it('hasLanes distinguishes empty from populated state', () => {
    expect(hasLanes(EMPTY_LIVE_LANES)).toBe(false);
    const lanes: LiveLanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 1), NOW);
    expect(hasLanes(lanes)).toBe(true);
  });

  it('falls back to subflow name for the label when no laneTitle is present', () => {
    const lanes = applyLaneEvent(
      EMPTY_LIVE_LANES,
      laneStart(1, 3, { laneTitle: undefined, laneConversationId: undefined }),
      NOW,
    );
    expect(row(lanes, 1).label).toBe('worker 2/3');
    expect(row(lanes, 1).laneConversationId).toBeUndefined();
  });

  it('retains session metadata when a later terminal event omits optional fields', () => {
    let lanes = applyLaneEvent(
      EMPTY_LIVE_LANES,
      laneStart(0, 1, { sessionKey: 'writer-main', sessionVisit: 2 }),
      NOW,
    );
    lanes = applyLaneEvent(
      lanes,
      laneDone(0, 1, 'completed', { sessionKey: undefined, sessionVisit: undefined }),
      NOW + 1,
    );

    expect(row(lanes, 0)).toMatchObject({
      status: 'completed',
      sessionKey: 'writer-main',
      sessionVisit: 2,
    });
  });

  it('keeps concurrent lane session badges isolated', () => {
    let lanes = applyLaneEvent(
      EMPTY_LIVE_LANES,
      laneStart(0, 2, { sessionKey: 'alpha', sessionVisit: 1 }),
      NOW,
    );
    lanes = applyLaneEvent(
      lanes,
      laneStart(1, 2, { sessionKey: 'beta', sessionVisit: 4 }),
      NOW + 1,
    );

    expect(row(lanes, 0)).toMatchObject({ sessionKey: 'alpha', sessionVisit: 1 });
    expect(row(lanes, 1)).toMatchObject({ sessionKey: 'beta', sessionVisit: 4 });
  });
});

describe('background children from different steps (issue #1749)', () => {
  const researcher = { laneRun: 'researcher-job', node: { nodeId: 'researcher-step' }, subflowName: 'researcher', laneTitle: 'Research why bread rises.' };
  const editor = { laneRun: 'editor-job', node: { nodeId: 'editor-step' }, subflowName: 'editor', laneTitle: 'Wait for a message from researcher.' };

  it('gives each child its own row with its own name and activity, though both are lane 1 of 1', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 1, researcher), NOW);
    lanes = applyLaneEvent(lanes, laneStart(0, 1, editor), NOW + 1);
    lanes = applyLaneEvent(lanes, ev({ type: 'node:enter', laneRun: 'researcher-job', laneIndex: 0, laneCount: 1, node: { nodeId: 'work', nodeName: 'researcher' } }), NOW + 2);
    lanes = applyLaneEvent(lanes, ev({ type: 'tool:call', laneRun: 'editor-job', laneIndex: 0, laneCount: 1, toolCallId: 't', name: 'subflow_wait' }), NOW + 3);
    const rows = laneList(lanes);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ label: 'Research why bread rises.', status: 'running', activity: 'researcher' });
    expect(rows[1]).toMatchObject({ label: 'Wait for a message from researcher.', status: 'running', activity: 'subflow_wait' });

    lanes = applyLaneEvent(lanes, laneDone(0, 1, 'completed', researcher), NOW + 4);
    expect(laneList(lanes).map((lane) => lane.status)).toEqual(['completed', 'running']);
  });

  it('keeps two children started from the same step apart', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 1, { ...researcher, laneRun: 'first-job', laneTitle: 'First' }), NOW);
    lanes = applyLaneEvent(lanes, laneStart(0, 1, { ...researcher, laneRun: 'second-job', laneTitle: 'Second' }), NOW + 1);
    expect(laneList(lanes).map((lane) => lane.label)).toEqual(['First', 'Second']);
  });

  it('a child that starts while another works joins it, also next to a finished one', () => {
    let lanes = applyLaneEvent(EMPTY_LIVE_LANES, laneStart(0, 1, researcher), NOW);
    lanes = applyLaneEvent(lanes, laneStart(0, 1, editor), NOW + 1);
    lanes = applyLaneEvent(lanes, laneDone(0, 1, 'completed', researcher), NOW + 2);
    lanes = applyLaneEvent(lanes, laneStart(0, 1, { ...researcher, laneRun: 'third-job', laneTitle: 'Third' }), NOW + 3);
    expect(laneList(lanes).map((lane) => [lane.label, lane.status])).toEqual([
      ['Research why bread rises.', 'completed'],
      ['Wait for a message from researcher.', 'running'],
      ['Third', 'running'],
    ]);
  });
});
