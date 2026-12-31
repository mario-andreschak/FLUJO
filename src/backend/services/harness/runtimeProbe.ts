import { runFlow } from '@/backend/execution/flow/runFlow';
import { acquireFlowRunAdmissionWhenAvailable, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { hashBehaviorFlow } from '@/backend/services/enduringAgents/behaviorRevisions';
import { authorizePersonaCoreAppAccess } from '@/backend/services/enduringAgents/personaCoreApps';
import { isUnattendedFlowInvocation } from '@/shared/types/execution/invocation';
import type { HarnessRun, HarnessToolTrace } from '@/shared/types/harness';
import type { HarnessOperation } from './engine';
import { evaluationRunsToolForReal } from './comparisonTools';
import { givenToolAnswers } from './toolAnswers';
import { harnessCandidateFlow } from './targets';
import { getHarnessModel } from './model';
import { withHarnessExecution, type HarnessExecutionScope } from './executionScope';

/** The agent cannot be tried on this example because a tool or document has no answer. */
export class HarnessUntestable extends Error {
  constructor(public readonly missing: string) { super(`There is no answer for ${missing}.`); }
}

/** The agent itself ended with an error on this example. */
export class HarnessAgentStopped extends Error {
  constructor(message: string, public readonly details: unknown) { super(message); }
}

/** The try did not end, and a tool of the outside world was already called. `cause` says what went wrong. */
export class HarnessRealToolRan extends Error {
  constructor(cause: unknown) { super('A real tool ran in a try that did not end.', { cause }); }
}

export async function probeHarnessRuntime(run: HarnessRun, operation: Extract<HarnessOperation, { kind: 'probe' }>,
  driver: Pick<HarnessExecutionScope, 'signal' | 'beforeCall' | 'afterCall' | 'asked' | 'earlier' | 'begunAt'>) {
  const { signal } = driver;
  const { example } = operation;
  const invocation = run.caseInvocations?.[example.id];
  const runtime = (invocation && run.runtimeVariants?.[invocation]) || run.runtime!;
  if (run.origin === 'automatic' && !example.source) {
    throw new Error('Recorded invocation semantics are missing. Collect fresh conversation evidence.');
  }
  const source = example.source ?? (runtime.invocation === 'flow' ? 'chat'
    : runtime.invocation === 'persona-behavior' ? 'subflow' : 'internal');
  const flow = harnessCandidateFlow({ ...runtime, flow: runtime.evaluationFlow ?? runtime.flow }, operation.system);
  const unattended = isUnattendedFlowInvocation(source);
  const input = { flowDefinition: flow, ...run.caseInputs?.[example.id],
    ...(run.caseMessages?.[example.id] ? { messages: run.caseMessages[example.id] } : { prompt: operation.user }) };
  const permit = await acquireFlowRunAdmissionWhenAvailable(input, { signal });
  const started = Date.now();
  const trace: HarnessToolTrace[] = [];
  const sourceConversations = new Set<string>(example.from ? [example.from.conversationId] : []);
  for (const [, chatId] of JSON.stringify([run.caseMessages?.[example.id], run.toolReplays?.[example.id]]).matchAll(/flujo:\/\/run\/([A-Za-z0-9_-]+)\//g)) {
    sourceConversations.add(chatId);
  }
  return withFlowRunAdmission(permit, async () => {
    const scope: HarnessExecutionScope = { signal, beforeCall: driver.beforeCall, afterCall: driver.afterCall,
      asked: driver.asked, earlier: driver.earlier, begunAt: driver.begunAt,
      runtime, calls: 0, replayed: 0, prompts: [], trace,
      resourceSnapshots: run.resourceSnapshots ??= {}, sourceConversations,
      personaToolPolicy: run.casePersonaToolPolicies?.[example.id],
      tools: structuredClone(run.toolReplays?.[example.id] ?? []),
      givenAnswer: givenToolAnswers(example.answers),
      realTools: run.input.realTools, realReads: run.input.realReads,
      runsForReal: name => evaluationRunsToolForReal(name, unattended),
      authorize: async model => { signal.throwIfAborted(); await getHarnessModel(model.id); } };
    const result = await withHarnessExecution(scope, () => runFlow({ ...input,
      source, mode: 'ephemeral', abortSignal: signal,
      requireApproval: false,
      ...(runtime.personaAttribution ? {
        ...(runtime.personaContext ? { personaInstructionContext: { ...runtime.personaContext, behaviorContentHash: hashBehaviorFlow(flow) } } : {}),
        personaAttribution: runtime.personaAttribution,
        personaCoreAppRefs: runtime.personaCoreAppRefs,
        behaviorToolRegistry: runtime.behaviorToolRegistry,
        executionAuthority: { signal, assertCurrent: async () => signal.throwIfAborted(),
          ...(runtime.personaCoreAppRefs ? { authorizePersonaCoreMcp: async (server: string) => {
            signal.throwIfAborted();
            await authorizePersonaCoreAppAccess(runtime.personaAttribution!.personaId, runtime.personaCoreAppRefs!, server);
          } } : {}),
          commitWhileCurrent: async task => { signal.throwIfAborted(); return task(); } },
      } : {}),
    }));
    signal.throwIfAborted();
    if (scope.failureKind === 'dispatch') throw scope.failure;
    if (scope.unanswered && operation.candidateId === 'baseline') throw new HarnessUntestable(scope.unanswered);
    if (result.status === 'error' && !scope.failed && operation.candidateId === 'baseline') {
      throw new HarnessAgentStopped(result.error?.message ?? 'The agent stopped with an error.', result.error?.details);
    }
    const evaluationFailure = scope.failed ?? (result.status === 'completed' ? undefined
      : result.error?.message ?? `The run ended as ${result.status}.`);
    return { output: result.outputText || evaluationFailure || '', evaluationFailure, durationMs: Date.now() - started, tokens: result.usage?.totalTokens ?? null,
      systemPrompts: scope.prompts, replayedTools: scope.replayed, toolTrace: trace,
      ...(scope.answeredBy ? { answeredBy: [...scope.answeredBy] } : {}) };
  }).catch(error => {
    throw trace.some(call => call.answeredBy === 'real') ? new HarnessRealToolRan(error) : error;
  });
}
