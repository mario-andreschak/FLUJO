import type { TranslationKey } from '@/frontend/i18n/messages';
import type { Flow } from '@/shared/types/flow';
import type { FlowValidationIssue } from '@/utils/shared/flowValidation';
import { removeSteps } from '../steps/stepEdits';
import { separateLines, setAfterAnswer } from '../steps/wayEdits';

interface Repair {
  label: TranslationKey;
  /** What the person reads when it is done, with Undo. */
  says: TranslationKey;
  repair: (agent: Flow, id: string) => Flow;
}

const REMOVE: Repair = { label: 'agentEdit.remove', says: 'agentEdit.removed', repair: (agent, id) => removeSteps(agent, [id]) };

const REPAIRS: Record<string, Repair> = {
  'human-line-both-ways': { label: 'agentBuild.both.repair', says: 'agentBuild.both.repaired', repair: separateLines },
  'human-continue-without-route': { label: 'agentBuild.check.stopAfterNo', says: 'agentBuild.check.stopsNow', repair: (agent, id) => setAfterAnswer(setAfterAnswer(agent, id, 'timed_out', 'stop'), id, 'rejected', 'stop') },
  'unreachable-node': REMOVE,
  'mcp-node-unconnected': REMOVE,
  'resource-node-unconnected': REMOVE,
};

/** What a button can do about a finding. What only the person can decide has none: there the step opens. */
export const repairOf = ({ code, nodeId }: FlowValidationIssue): Repair | undefined => nodeId ? REPAIRS[code] : undefined;
