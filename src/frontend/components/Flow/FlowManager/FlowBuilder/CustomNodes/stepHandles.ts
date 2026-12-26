import type { TranslationKey } from '@/frontend/i18n/messages';
import type { NodeType } from '@/shared/types/flow';
import { HUMAN_ROUTE_HANDLES } from '@/utils/shared/humanStep';
import type { Side } from '../Canvas/mapEditing';

export interface StepHandle {
  id: string;
  side: Side;
  type: 'source' | 'target';
  /** How far down the side it sits. The middle when missing. */
  at?: string;
  /** What a click beside it adds. */
  adds?: 'step' | 'app' | 'file';
  title: TranslationKey;
}

const into = (id: string, side: Side = 'top'): StepHandle => ({ id, side, type: 'target', title: 'agentBuild.dot.in' });
const outOf = (id: string, side: Side = 'bottom', more: Partial<StepHandle> = {}): StepHandle => ({
  id, side, type: 'source', title: more.adds === 'app' ? 'agentBuild.dot.app' : more.adds === 'file' ? 'agentBuild.dot.file' : 'agentBuild.dot.out', ...more,
});

/** Where connections start and end. Saved agents name these ids, so an id never changes. */
export const STEP_HANDLES: Record<NodeType, readonly StepHandle[]> = {
  start: [into('start-top'), outOf('start-bottom', 'bottom', { adds: 'step' })],
  process: [
    into('process-top'),
    outOf('process-bottom', 'bottom', { adds: 'step' }),
    outOf('process-left-mcp', 'left', { at: '30%', adds: 'app' }),
    outOf('process-right-mcp', 'right', { at: '30%', adds: 'app' }),
    outOf('process-left-resource', 'left', { at: '70%', adds: 'file' }),
    outOf('process-right-resource', 'right', { at: '70%', adds: 'file' }),
  ],
  finish: [into('finish-top')],
  mcp: [into('mcp-top'), into('mcp-right', 'right'), outOf('mcp-bottom'), into('mcp-left', 'left')],
  subflow: [into('subflow-top'), outOf('subflow-bottom', 'bottom', { adds: 'step' })],
  resource: [into('resource-in', 'left'), outOf('resource-out', 'right', { adds: 'step' })],
  signal: [into('signal-top'), outOf('signal-bottom', 'bottom', { adds: 'step' })],
  static: [
    into('static-top'),
    outOf('static-bottom', 'bottom', { adds: 'step' }),
    outOf('static-left-mcp', 'left', { adds: 'app' }),
    outOf('static-right-mcp', 'right', { adds: 'app' }),
  ],
  human: [
    into('human-top'),
    outOf('human-bottom', 'bottom', { adds: 'step', title: 'flows.human.handleYes' }),
    outOf(HUMAN_ROUTE_HANDLES.rejected, 'left', { title: 'flows.human.handleNo' }),
    outOf(HUMAN_ROUTE_HANDLES.timed_out, 'right', { title: 'flows.human.handleTimeout' }),
  ],
  trigger: [outOf('trigger-bottom')],
};
