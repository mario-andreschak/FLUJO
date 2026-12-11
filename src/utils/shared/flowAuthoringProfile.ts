import type { Flow } from '@/shared/types/flow';
import { humanRouteOfEdge } from './humanStep';
import {
  getGuidedSubagentLinks,
  isCanonicalGuidedSubagent,
} from '@/utils/shared/guidedSubagents';

export type FlowAuthoringMode = 'guided' | 'advanced';

const ADVANCED_PROCESS_PROPERTIES = new Set([
  'terminalRouting',
  'maxTurns',
  'excludeModelPrompt',
  'excludeStartNodePrompt',
  'excludeSystemPrompt',
  'excludeSystemPromptSections',
  'allowedTools',
  'isolatedPrompt',
  'allowCallerPrompt',
  'enableTodoTool',
  'workflowScript',
  'toolLoading',
  'codeMode',
  'toolResultLimit',
  'captureVariable',
  'captureResource',
  'captureKv',
  'resourceNodes',
]);

const ADVANCED_SUBFLOW_PROPERTIES = new Set([
  'parallelSubflowIds',
  'parallelSubflowIdsVar',
  'mapOverList',
  'itemSplit',
  'sequential',
  'allowCallerFanout',
  'spawnBriefs',
  'concurrencyLimit',
  'joinSeparator',
  'errorStrategy',
  'allowCallerPrompt',
  'saveConversation',
  'sessionKey',
  'captureVariable',
  'captureResource',
  'captureKv',
]);

/** True when Guided mode would hide authored behavior on this flow. */
export function flowUsesAdvancedFeatures(flow: Pick<Flow, 'nodes' | 'edges'>): boolean {
  const nodeById = new Map((flow.nodes ?? []).map(node => [node.id, node]));
  const guidedSubagentPairs = new Set(
    getGuidedSubagentLinks(flow.nodes ?? [], flow.edges ?? [])
      .filter(link => {
        const subflow = nodeById.get(link.subflowNodeId);
        return !!subflow && isCanonicalGuidedSubagent(subflow);
      })
      .map(link => `${link.processNodeId}\u0000${link.subflowNodeId}`),
  );
  const guidedSubagentNodeIds = new Set(
    [...guidedSubagentPairs].map(pair => pair.split('\u0000')[1]),
  );
  for (const node of flow.nodes ?? []) {
    // Guided allow-list (issue #380 decision record: docs/architecture/flowspec-node-inclusion-policy.md).
    // Any node type NOT in this list — including 'static', 'resource', 'signal', 'trigger' — flags the
    // flow as advanced. This is intentional: those types are Advanced/FlowSpec-only by design, not an
    // oversight, so do not "fix" this list by adding them without updating the policy doc first.
    // 'human' is Guided only while a no or a time-out stops the run (checked below).
    if (!['start', 'process', 'finish', 'subflow', 'mcp', 'human'].includes(node.type ?? '')) return true;
    const properties = node.data?.properties ?? {};
    const keys = Object.keys(properties);
    if (node.type === 'human' && (properties.onReject === 'continue' || properties.onTimeout === 'continue')) return true;
    if (node.type === 'process' && keys.some((key) => ADVANCED_PROCESS_PROPERTIES.has(key))) return true;
    if (node.type === 'subflow' && keys.some((key) => ADVANCED_SUBFLOW_PROPERTIES.has(key))) return true;
    if (
      node.type === 'process' &&
      (
        (properties.inputMode !== undefined && properties.inputMode !== 'full-history') ||
        (properties.outputMode !== undefined && properties.outputMode !== 'latest-message')
      )
    ) return true;
    if (
      node.type === 'subflow' &&
      (
        // Newly created Guided sub-agents persist these two defaults even
        // though the simple UI does not expose their advanced alternatives.
        // Legacy absence is also safe; any non-default explicit choice is not.
        (properties.resultPresentation !== undefined && properties.resultPresentation !== 'separate') ||
        (properties.sessionScope !== undefined && properties.sessionScope !== 'per-key') ||
        (properties.inputMode !== undefined && properties.inputMode !== (
          guidedSubagentNodeIds.has(node.id) ? 'isolated' : 'full-history'
        )) ||
        (properties.outputMode !== undefined && properties.outputMode !== 'final-only')
      )
    ) return true;
  }
  return (flow.edges ?? []).some((edge) => {
    const data = edge.data as Record<string, unknown> | undefined;
    if (data?.bidirectional === true) {
      const forward = `${edge.source}\u0000${edge.target}`;
      const reverse = `${edge.target}\u0000${edge.source}`;
      if (!guidedSubagentPairs.has(forward) && !guidedSubagentPairs.has(reverse)) return true;
    }
    // A connection drawn for one answer of a Human step is a branch the simple builder cannot show.
    return !!data?.condition || data?.edgeType === 'resource' || humanRouteOfEdge(edge) !== undefined;
  });
}
