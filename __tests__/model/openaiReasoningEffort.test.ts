/**
 * OpenAI-compatible per-model reasoning effort (#1796):
 * - Optional `reasoningEffort`, `reasoningEffortOptions`, and `reasoningEffortWire`
 *   (`reasoning_effort` | `chat_template_kwargs` | `both`) on OpenAI-compatible models.
 * - Save-time validation against `reasoningEffortOptions`.
 * - Wire placement on both non-streaming and streaming requests + SDK request trace capture.
 * - Per-node Flow ProcessNode override (including FlowSpec compile/round-trip & validation).
 * - Live / next-turn effort updates without `409 MODEL_CATALOG_BUSY` while chats run.
 */
import { StorageKey } from '@/shared/types/storage';
import type { Model } from '@/shared/types/model';
import {
  getModelConfigurationCapabilities,
  validateModelConfiguration,
} from '@/shared/types/model/provider';
import { applyOpenAiReasoningEffort, OpenAiAdapter } from '@/backend/services/model/adapters/openaiAdapter';
import type { SdkRequestSnapshot } from '@/backend/services/model/adapters/types';
import { compileFlowSpec, flowToSpec } from '@/utils/shared/flowSpecCompiler';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/flow/defaultAgent', () => ({ adoptFirstModelForDefaultAgent: jest.fn(async () => false) }));

import { POST as createModel } from '@/app/api/model/route';
import { PUT as putModel } from '@/app/api/model/[id]/route';
import {
  admitCatalogModel,
  assertCatalogAdmissionCurrent,
  withModelCatalogLease,
} from '@/backend/services/model/catalogAdmission';
import { retireIdleModelCatalogReader } from '@/backend/services/enduringAgents/runtimeLock';
import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';
import type { ProcessNodeParams, SharedState } from '@/backend/execution/flow/types';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { ensureWorkspaceDirs } from '@/utils/workspace';

const vllmQwen: Model = {
  id: 'vllm-qwen4',
  name: 'Qwen/Qwen4-235B',
  displayName: 'Velita Qwen4',
  provider: 'openai',
  adapter: 'openai',
  baseUrl: 'http://127.0.0.1:8000/v1',
  ApiKey: '${global:vllm_key}',
  reasoningEffortOptions: ['off', 'low', 'high', 'xhigh'],
  reasoningEffort: 'high',
  reasoningEffortWire: 'chat_template_kwargs',
};

const otherModel: Model = {
  id: 'other-openai',
  name: 'gpt-4.1',
  displayName: 'Other OpenAI',
  provider: 'openai',
  adapter: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  ApiKey: '${global:openai_key}',
};

const req = (body: unknown) => ({ json: async () => body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe('OpenAI-compatible per-model reasoning effort (#1796)', () => {
  describe('configuration capabilities and save-time validation', () => {
    it('restricts effortLevels to reasoningEffortOptions when configured and rejects values outside the list', () => {
      const caps = getModelConfigurationCapabilities('openai', 'openai', vllmQwen.name, vllmQwen.reasoningEffortOptions);
      expect(caps.effortLevels).toEqual(['off', 'low', 'high', 'xhigh']);
      expect(caps.customEffortConfig).toBe(true);

      for (const effort of ['off', 'low', 'high', 'xhigh']) {
        expect(validateModelConfiguration({ ...vllmQwen, reasoningEffort: effort })).toBeUndefined();
      }
      for (const rejected of ['medium', 'max', 'ultra']) {
        expect(validateModelConfiguration({ ...vllmQwen, reasoningEffort: rejected }))
          .toMatch(/not allowed.*off, low, high, xhigh/);
      }
    });

    it('rejects custom effort lists and wire formats on non-OpenAI-compatible adapters', () => {
      expect(validateModelConfiguration({
        provider: 'anthropic',
        adapter: 'anthropic',
        name: 'claude-opus-5-5',
        reasoningEffortOptions: ['low', 'high'],
      })).toMatch(/only supported on OpenAI-compatible/);

      expect(validateModelConfiguration({
        provider: 'gemini',
        adapter: 'gemini',
        name: 'gemini-3.1-pro-preview',
        reasoningEffortWire: 'chat_template_kwargs',
      })).toMatch(/only supported on OpenAI-compatible/);

      expect(validateModelConfiguration({
        ...vllmQwen,
        reasoningEffortWire: 'invalid-wire',
      })).toMatch(/wire format must be one of/);
    });
  });

  describe('wire formatting and SDK request trace capture', () => {
    it('applies reasoning_effort, chat_template_kwargs.reasoning_effort, or both per model', () => {
      const defaultBody: Record<string, unknown> = { model: 'm' };
      applyOpenAiReasoningEffort(defaultBody, { provider: 'openai', reasoningEffort: 'xhigh' });
      expect(defaultBody).toEqual({ model: 'm', reasoning_effort: 'xhigh' });

      const vllmBody: Record<string, unknown> = { model: 'm' };
      applyOpenAiReasoningEffort(vllmBody, {
        provider: 'openai',
        reasoningEffort: 'xhigh',
        reasoningEffortWire: 'chat_template_kwargs',
      });
      expect(vllmBody).toEqual({
        model: 'm',
        chat_template_kwargs: { reasoning_effort: 'xhigh' },
      });

      const bothBody: Record<string, unknown> = { model: 'm' };
      applyOpenAiReasoningEffort(bothBody, {
        provider: 'openai',
        reasoningEffort: 'off',
        reasoningEffortWire: 'both',
      });
      expect(bothBody).toEqual({
        model: 'm',
        reasoning_effort: 'off',
        chat_template_kwargs: { reasoning_effort: 'off' },
      });
    });

    it('sends configured effort on every chat completion and records it in the SDK request trace', async () => {
      const sentBodies: Record<string, unknown>[] = [];
      const traceSnapshots: SdkRequestSnapshot[] = [];

      class StubOpenAiAdapter extends OpenAiAdapter {
        protected override createClient() {
          return {
            chat: {
              completions: {
                create: async (body: Record<string, unknown>) => {
                  sentBodies.push(body);
                  if (body.stream) {
                    return (async function* () {
                      yield {
                        id: 'cmpl-stream',
                        created: 1,
                        model: String(body.model),
                        choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
                      };
                    })();
                  }
                  return {
                    id: 'cmpl-1',
                    object: 'chat.completion',
                    created: 1,
                    model: String(body.model),
                    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok', refusal: null }, logprobs: null }],
                  };
                },
              },
            },
          } as never;
        }
      }

      const adapter = new StubOpenAiAdapter();
      const baseInput = {
        model: { ...vllmQwen, reasoningEffort: 'xhigh', reasoningEffortWire: 'both' as const },
        apiKey: 'test-key',
        messages: [{ role: 'user' as const, content: 'Hi' }],
        onSdkRequest: async (snapshot: SdkRequestSnapshot) => {
          traceSnapshots.push(snapshot);
          return `dispatch-${traceSnapshots.length}`;
        },
        onSdkRequestResult: async () => undefined,
      };

      await adapter.createCompletion(baseInput);
      await adapter.createStreamCompletion(baseInput);

      expect(sentBodies).toHaveLength(2);
      expect(traceSnapshots).toHaveLength(2);
      for (const body of sentBodies) {
        expect(body.reasoning_effort).toBe('xhigh');
        expect(body.chat_template_kwargs).toEqual({ reasoning_effort: 'xhigh' });
      }
      for (const snapshot of traceSnapshots) {
        const traced = snapshot.request as Record<string, unknown>;
        expect(traced.reasoning_effort).toBe('xhigh');
        expect(traced.chat_template_kwargs).toEqual({ reasoning_effort: 'xhigh' });
      }
    });
  });

  describe('per-node Flow override and FlowSpec round-trip', () => {
    it('compiles, validates, and round-trips process node reasoningEffort in FlowSpec', () => {
      const valid = compileFlowSpec(
        {
          name: 'qwen_flow',
          nodes: [
            { key: 'start', type: 'start', label: 'Start' },
            { key: 'lead', type: 'process', label: 'Lead', model: vllmQwen.id, reasoningEffort: 'xhigh' },
            { key: 'finish', type: 'finish', label: 'Finish' },
          ],
          edges: [
            { from: 'start', to: 'lead' },
            { from: 'lead', to: 'finish' },
          ],
        },
        { models: [vllmQwen] },
      );
      expect(valid.issues.filter(issue => issue.severity === 'error')).toEqual([]);
      expect(valid.flow).not.toBeNull();
      const processNode = valid.flow!.nodes.find(node => node.type === 'process');
      expect(processNode?.data.properties?.reasoningEffort).toBe('xhigh');
      const backToSpec = flowToSpec(valid.flow!);
      expect(backToSpec.nodes.find(node => node.type === 'process')?.reasoningEffort).toBe('xhigh');

      const invalid = compileFlowSpec(
        {
          name: 'bad_effort_flow',
          nodes: [
            { key: 'start', type: 'start', label: 'Start' },
            { key: 'lead', type: 'process', label: 'Lead', model: vllmQwen.id, reasoningEffort: 'medium' },
            { key: 'finish', type: 'finish', label: 'Finish' },
          ],
          edges: [
            { from: 'start', to: 'lead' },
            { from: 'lead', to: 'finish' },
          ],
        },
        { models: [vllmQwen] },
      );
      expect(invalid.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            severity: 'error',
            code: 'invalid-reasoning-effort',
          }),
        ]),
      );
    });
  });

  describe('REST routes, ProcessNode validation, and live effort edits while chats run', () => {
    let savedWait: string | undefined;
    beforeEach(async () => {
      savedWait = process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS;
      process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = '100';
      await ensureWorkspaceDirs();
      await saveItem(StorageKey.MODELS, []);
    });
    afterEach(async () => {
      await retireIdleModelCatalogReader();
      if (savedWait === undefined) delete process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS;
      else process.env.FLUJO_MODEL_CATALOG_WRITER_WAIT_MS = savedWait;
    });

    it('rejects disallowed effort values when creating or updating via API, and saves valid ones', async () => {
      const badCreate = await createModel(req({ ...vllmQwen, reasoningEffort: 'medium' }));
      expect(badCreate.status).toBe(400);
      await expect(badCreate.json()).resolves.toMatchObject({
        error: expect.stringMatching(/not allowed/),
      });

      const okCreate = await createModel(req(vllmQwen));
      expect(okCreate.status).toBe(201);
      await expect(okCreate.json()).resolves.toMatchObject({
        id: vllmQwen.id,
        reasoningEffort: 'high',
        reasoningEffortOptions: ['off', 'low', 'high', 'xhigh'],
        reasoningEffortWire: 'chat_template_kwargs',
      });

      const badUpdate = await putModel(req({ ...vllmQwen, reasoningEffort: 'max' }), ctx(vllmQwen.id));
      expect(badUpdate.status).toBe(400);
      await expect(badUpdate.json()).resolves.toMatchObject({
        error: expect.stringMatching(/not allowed/),
      });
    });

    it('updates reasoningEffort while another chat holds the catalog without MODEL_CATALOG_BUSY and applies on next turn', async () => {
      await saveItem(StorageKey.MODELS, [otherModel, vllmQwen]);

      let finishCall!: () => void;
      let admitted!: () => void;
      const done = new Promise<void>(resolve => { finishCall = resolve; });
      const ready = new Promise<void>(resolve => { admitted = resolve; });

      const running = withModelCatalogLease(async () => {
        const own = await admitCatalogModel(otherModel.id);
        admitted();
        await done;
        await assertCatalogAdmissionCurrent(own);
      });

      await ready;
      // Editing ONLY reasoningEffort / reasoningEffortWire succeeds immediately while the chat runs.
      const edited = await putModel(
        req({ ...vllmQwen, reasoningEffort: 'xhigh', reasoningEffortWire: 'both' }),
        ctx(vllmQwen.id),
      );
      expect(edited.status).toBe(200);
      await expect(edited.json()).resolves.toMatchObject({
        id: vllmQwen.id,
        reasoningEffort: 'xhigh',
        reasoningEffortWire: 'both',
      });

      // The next turn / new admission immediately sees the updated effort.
      const nextAdmission = await withModelCatalogLease(() => admitCatalogModel(vllmQwen.id));
      expect(nextAdmission.model.reasoningEffort).toBe('xhigh');
      expect(nextAdmission.model.reasoningEffortWire).toBe('both');

      // Meanwhile, a non-effort edit of the model the chat is using still waits for it.
      const renamedWhileBusy = await putModel(
        req({ ...otherModel, displayName: 'Renamed while busy' }),
        ctx(otherModel.id),
      );
      expect(renamedWhileBusy.status).toBe(409);
      await expect(renamedWhileBusy.json()).resolves.toMatchObject({ code: 'MODEL_CATALOG_BUSY' });

      finishCall();
      await expect(running).resolves.toBeUndefined();
      expect((await loadItem<Model[]>(StorageKey.MODELS, [])).find(m => m.id === vllmQwen.id)?.reasoningEffort).toBe('xhigh');
    });

    it('rejects a ProcessNode reasoningEffort override outside the bound model\'s allowed values during prep', async () => {
      await saveItem(StorageKey.MODELS, [vllmQwen]);
      const params: ProcessNodeParams = {
        id: 'proc-1',
        label: 'Lead Step',
        type: 'process',
        properties: {
          boundModel: vllmQwen.id,
          reasoningEffort: 'medium',
        },
      };
      const state = {
        trackingInfo: { executionId: 'exec-1', startTime: 1, nodeExecutionTracker: [] },
        messages: [],
        flowId: 'flow-1',
        conversationId: 'conv-1',
        title: 'Test',
        createdAt: 1,
        updatedAt: 1,
      } as unknown as SharedState;

      await expect(new ProcessNode().prep(state, params)).rejects.toThrow(/reasoningEffort "medium".*off, low, high, xhigh/);
    });

    it('overrides the bound model\'s effort per ProcessNode end-to-end and records the override in the request trace', async () => {
      const lowDefaultModel: Model = {
        ...vllmQwen,
        id: 'vllm-qwen4-low',
        displayName: 'Velita Qwen4 Low',
        reasoningEffort: 'low',
        reasoningEffortWire: 'chat_template_kwargs',
      };
      await saveItem(StorageKey.MODELS, [lowDefaultModel]);

      const { ModelHandler } = await import('@/backend/execution/flow/handlers/ModelHandler');
      const sentBodies: Record<string, unknown>[] = [];
      const traceSnapshots: SdkRequestSnapshot[] = [];

      class StubOpenAiAdapter extends OpenAiAdapter {
        protected override createClient() {
          return {
            chat: {
              completions: {
                create: async (body: Record<string, unknown>) => {
                  sentBodies.push(body);
                  return {
                    id: 'cmpl-node-override',
                    object: 'chat.completion',
                    created: 1,
                    model: String(body.model),
                    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done', refusal: null }, logprobs: null }],
                  };
                },
              },
            },
          } as never;
        }
      }

      const stubAdapter = new StubOpenAiAdapter();
      const origCreate = OpenAiAdapter.prototype.createCompletion;
      const adapterSpy = jest.spyOn(OpenAiAdapter.prototype, 'createCompletion').mockImplementation(function (this: OpenAiAdapter, input) {
        if (this === stubAdapter) return origCreate.call(this, input);
        return stubAdapter.createCompletion({
          ...input,
          onSdkRequest: async snapshot => {
            traceSnapshots.push(snapshot);
            return 'dispatch-e2e-1';
          },
        });
      });
      const keySpy = jest.spyOn(
        (await import('@/backend/services/model')).modelService,
        'resolveAndDecryptApiKey',
      ).mockResolvedValue('decrypted-vllm-key');

      try {
        const params: ProcessNodeParams = {
          id: 'proc-lead',
          label: 'Lead Step',
          type: 'process',
          properties: {
            boundModel: lowDefaultModel.id,
            reasoningEffort: 'xhigh',
          },
        };
        const state = {
          trackingInfo: { executionId: 'exec-2', startTime: 1, nodeExecutionTracker: [] },
          messages: [{ id: 'u1', role: 'user', content: 'Solve hard task', timestamp: 1 }],
          flowId: 'flow-2',
          conversationId: 'conv-2',
          title: 'Lead Run',
          createdAt: 1,
          updatedAt: 1,
        } as unknown as SharedState;

        const prepResult = await new ProcessNode().prep(state, params);
        const result = await ModelHandler.callModel({
          modelId: prepResult.boundModel,
          modelCatalogAdmission: prepResult.modelCatalogAdmission,
          prompt: prepResult.currentPrompt,
          messages: prepResult.messages,
          modelOverrides: { reasoningEffort: params.properties?.reasoningEffort },
          nodeId: params.id,
          nodeName: params.label,
        });

        expect(result.success).toBe(true);
        expect(sentBodies).toHaveLength(1);
        expect(sentBodies[0].chat_template_kwargs).toEqual({ reasoning_effort: 'xhigh' });
        expect(sentBodies[0].reasoning_effort).toBeUndefined();
        expect(traceSnapshots).toHaveLength(1);
        expect((traceSnapshots[0].request as Record<string, unknown>).chat_template_kwargs)
          .toEqual({ reasoning_effort: 'xhigh' });
      } finally {
        adapterSpy.mockRestore();
        keySpy.mockRestore();
      }
    });
  });
});
