import type { Translator } from './core';
import type { TranslationKey } from './messages';

export interface LocalizableFlowIssue {
  code: string;
  message: string;
  nodeId?: string;
  nodeLabel?: string;
}

/** The findings of the check that a person reads with the same words. */
const CODES_OF: Partial<Record<TranslationKey, readonly string[]>> = {
  'validation.noStart': ['no-start-node'],
  'validation.multipleStart': ['multiple-start-nodes'],
  'validation.noFinish': ['no-finish-node'],
  'validation.unknownSetting': [
    'static-invalid-injectonce', 'invalid-terminal-routing', 'tool-free-terminal-route-invalid', 'tool-free-terminal-tools-denied',
    'human-invalid-mode', 'human-invalid-choice', 'static-invalid-result-format', 'static-invalid-onerror', 'static-mock-fail-policy', 'static-mock-require-approval',
  ],
  'validation.processNoModel': ['process-missing-model', 'model-decision-no-model'],
  'validation.processModelMissing': ['process-model-missing', 'model-decision-unknown-model'],
  'validation.processModelStandIn': ['process-model-stand-in'],
  'validation.modelNotAllowed': ['model-outside-allowed'],
  'validation.subflowTargetMissing': ['subflow-target-missing'],
  'validation.mcpNoServer': ['mcp-missing-server'],
  'validation.serverMissing': ['mcp-server-missing', 'resource-server-missing'],
  'validation.serverDisconnected': ['mcp-server-disconnected'],
  'validation.nodeUnconnected': ['mcp-node-unconnected', 'resource-node-unconnected'],
  'validation.resourceIncomplete': ['resource-missing-binding'],
  'validation.invalidName': ['resource-run-name', 'subflow-parallel-var-name', 'capture-var-name', 'static-capture-var-name', 'capture-kv-name', 'kv-ref-name', 'human-invalid-output-variable'],
  'validation.staticResourceProduced': ['resource-produce-static'],
  'validation.multipleProducers': ['resource-multiple-producers'],
  'validation.neverProduced': ['resource-consumed-never-produced'],
  'validation.signalNoTopic': ['signal-missing-topic'],
  'validation.startNoOutgoing': ['start-no-outgoing'],
  'validation.unreachable': ['unreachable-node'],
  'validation.circle': ['circle-without-end'],
  'validation.bothWays': ['human-line-both-ways'],
  'validation.sameAfterAnswers': ['human-continue-without-route'],
  'validation.personUnfinished': [
    'human-missing-prompt', 'human-invalid-timeout', 'human-invalid-review', 'human-missing-fields', 'human-too-many-fields', 'human-invalid-field',
  ],
  'validation.fixedEmpty': ['static-no-entries'],
  'validation.fixedUnfinished': ['static-human-gate-text', 'static-toolcall-missing-name', 'static-toolcall-invalid-json', 'static-real-toolcall-missing-server', 'model-decision-invalid'],
  'validation.fixedOnce': ['static-injectonce-without-loop'],
  'validation.fixedNotWired': ['static-real-toolcall-not-wired'],
  'validation.fixedLater': ['static-toolcall-unverifiable-json'],
  'validation.fixedRule': ['decision-rule-invalid'],
  'validation.fixedNoFallback': ['decision-no-fallback'],
  'validation.subflowOneOutgoing': ['subflow-multiple-outgoing'],
  'validation.incompatibleOptions': [
    'subflow-both-targets', 'subflow-map-and-parallel', 'subflow-spawn-and-parallel', 'subflow-spawn-and-map', 'subflow-map-and-parallel-var', 'subflow-map-and-caller-fanout',
  ],
  'validation.subflowNoChild': ['subflow-map-no-child', 'subflow-spawn-no-child'],
  'validation.dynamicTargetsMissing': ['subflow-parallel-var-uncaptured'],
  'validation.concurrency': ['subflow-concurrency-limit'],
  'validation.conditionWrongNode': ['edge-condition-non-process'],
  'validation.invalidCondition': ['edge-condition-kind', 'edge-condition-value', 'edge-condition-variable', 'edge-condition-regex'],
  'validation.noFallback': ['edge-condition-no-fallback'],
  'validation.missingReference': ['var-ref-uncaptured'],
  'validation.handoffObsolete': ['handoff-pill-obsolete'],
  'validation.toolDisconnected': ['tool-pill-disconnected'],
  'validation.toolUnavailable': ['tool-unavailable', 'require-approval-unknown-tool'],
  'validation.handoffUnused': ['handoff-target-unreferenced'],
  'validation.filesUnavailable': ['process-filepath-mcp-unavailable'],
  'validation.filesNotAllowed': ['process-filepath-mcp-roots-missing'],
  'validation.serverNoTools': ['mcp-server-no-tools'],
};

const KEY_OF = new Map(Object.entries(CODES_OF).flatMap(([key, codes]) => codes.map(code => [code, key as TranslationKey])));

export function localizeFlowIssue(issue: LocalizableFlowIssue, t: Translator): string {
  const key = KEY_OF.get(issue.code);
  return key ? t(key, { node: issue.nodeLabel ?? issue.nodeId ?? '' }) : issue.message;
}

export const hasPlainWords = (code: string) => KEY_OF.has(code);
