import axios, { AxiosError } from 'axios';
import OpenAI from 'openai';
import { createLogger } from '@/utils/logger';
import { ModelTestAttempt, ModelTestResult } from '@/shared/types/model/response';
import { Model, normalizeMaxTokens } from '@/shared/types/model';
import { ModelAdapter, resolveModelAdapter } from '@/shared/types/model/provider';
import { createOpenAIClient, getProviderDefaultHeaders } from './openaiClient';
import {
  getCompletionAdapter,
  describeCompletionAdapter,
  resolveOpenRouterMediaRoute,
} from './adapters';
import type { OpenRouterMediaKind } from './adapters';
import { FleetModelError } from './adapters/fleetModelError';
import { fromResponse } from './adapters/openaiResponsesAdapter';
import { testModelToolConnection } from './testToolConnection';
import { inspectAntigravityRuntime } from './adapters/antigravityCliDiscovery';
import { runAntigravityRecheck } from './adapters/antigravitySignIn';
import { RefusedError } from '@/shared/refusal';
import { isRecord } from '@/shared/utils/records';
import { answerInTime } from './answerInTime';
import { looksLikeUsageLimit } from '@/backend/execution/flow/retryAfter';

const log = createLogger('backend/services/model/testConnection');

// A deliberately tiny prompt: we only care about transport + auth, not output.
const TEST_MESSAGES = [
  { role: 'user' as const, content: "Reply with the single word: pong" },
];

// Errors whose message points at the keep-alive / connection-reuse transport
// bug rather than a genuine provider rejection.
const TRANSPORT_ERROR_PATTERNS = [
  'premature close',
  'econnreset',
  'socket hang up',
  'epipe',
  'und_err',
  'terminated',
  'network',
  'fetch failed',
];

/** A provider message as one sentence: no trailing dots, so "… limit." never becomes "… limit..". */
function asSentence(message: string | undefined, fallback = 'unknown error'): string {
  return (message ?? '').trim().replace(/[.\s]+$/, '') || fallback;
}

function looksLikeTransportError(message: string | undefined): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  return TRANSPORT_ERROR_PATTERNS.some(p => m.includes(p));
}

function pickHeaders(headers: object | undefined): Record<string, string> | undefined {
  if (!headers) return undefined;
  const keep = ['retry-after', 'x-ratelimit-reset', 'x-ratelimit-remaining', 'x-ratelimit-limit'];
  const out: Record<string, string> = {};
  for (const [k, value] of Object.entries(headers)) {
    if (keep.includes(k.toLowerCase())) out[k.toLowerCase()] = String(value);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Attempt the test request via the OpenAI SDK (the same hardened client the
 * flow engine uses). This is the authoritative "will my flows work" check.
 */
async function attemptViaSdk(modelName: string, baseUrl: string | undefined, apiKey: string, provider?: string, responses = false, signal?: AbortSignal): Promise<ModelTestAttempt> {
  const started = Date.now();
  try {
    // maxRetries: 0 here so the user sees the raw first-attempt outcome rather
    // than a silently-retried result; flows still use the default retries.
    const client = createOpenAIClient({
      apiKey,
      baseURL: baseUrl,
      maxRetries: 0,
      defaultHeaders: getProviderDefaultHeaders(provider),
    });
    const raw = await answerInTime<OpenAI.Responses.Response | OpenAI.ChatCompletion>(signal, inTime => responses ? client.responses.create({
      model: modelName,
      input: TEST_MESSAGES,
      store: false,
    }, { signal: inTime }) : client.chat.completions.create({
      model: modelName,
      messages: TEST_MESSAGES,
    }, { signal: inTime }));
    const durationMs = Date.now() - started;

    // Some providers (OpenRouter) return 200 with an error object in the body.
    const maybeError = 'error' in raw && isRecord(raw.error) ? raw.error : undefined;
    if (maybeError) {
      return {
        ok: false,
        durationMs,
        error: {
          message: typeof maybeError.message === 'string'
            ? maybeError.message
            : 'Provider returned an error in the response body',
          code: maybeError.code !== undefined ? String(maybeError.code) : undefined,
          type: typeof maybeError.type === 'string' ? maybeError.type : undefined,
          body: maybeError,
        },
      };
    }

    const completion = responses
      ? fromResponse(raw as OpenAI.Responses.Response, modelName).completion
      : raw as OpenAI.ChatCompletion;
    return {
      ok: true,
      status: 200,
      durationMs,
      content: completion.choices?.[0]?.message?.content?.slice(0, 500) ?? '',
      usage: completion.usage ? { ...completion.usage } : undefined,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    if (error instanceof OpenAI.APIError) {
      const body = 'error' in error ? error.error : undefined;
      const headers = pickHeaders(error.headers as Record<string, unknown> | undefined);
      return {
        ok: false,
        status: error.status,
        durationMs,
        error: {
          name: error.name,
          message: error.message,
          status: error.status,
          code: error.code ?? undefined,
          type: error.type ?? undefined,
          param: error.param ?? undefined,
          retryAfter: headers?.['retry-after'],
          headers,
          body,
          stack: error.stack,
        },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      durationMs,
      error: {
        name: error instanceof Error ? error.name : undefined,
        message,
        code: error && typeof error === 'object' && 'code' in error && error.code !== undefined
          ? String(error.code)
          : undefined,
        values: error instanceof RefusedError ? error.values : undefined,
        stack: error instanceof Error ? error.stack : undefined,
      },
    };
  }
}

/**
 * Attempt the same request via axios. axios uses Node's http(s) module directly
 * (no node-fetch/agentkeepalive layer), so if the SDK fails with a transport
 * error but axios succeeds, the failure is the keep-alive/transport bug, not
 * the provider or the key.
 */
async function attemptViaAxios(modelName: string, baseUrl: string | undefined, apiKey: string, provider?: string, responses = false, signal?: AbortSignal): Promise<ModelTestAttempt> {
  const started = Date.now();
  const base = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = `${base}/${responses ? 'responses' : 'chat/completions'}`;
  try {
    const response = await answerInTime(signal, inTime => axios.post(
      url,
      responses
        ? { model: modelName, input: TEST_MESSAGES, store: false }
        : { model: modelName, messages: TEST_MESSAGES },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          // Same attribution headers as the SDK path, so the cross-check
          // exercises the identical wire request.
          ...(getProviderDefaultHeaders(provider) ?? {}),
        },
        signal: inTime,
        // Don't throw on non-2xx; we inspect the status ourselves below.
        validateStatus: () => true,
      }
    ));
    const durationMs = Date.now() - started;
    const data = response.data;

    if (response.status < 200 || response.status >= 300 || data?.error) {
      const body = data?.error ?? data;
      return {
        ok: false,
        status: response.status,
        durationMs,
        error: {
          message: body?.message || `HTTP ${response.status}`,
          status: response.status,
          code: body?.code !== undefined ? String(body.code) : undefined,
          type: body?.type,
          headers: pickHeaders(response.headers),
          body,
        },
      };
    }

    const completion = responses ? fromResponse(data, modelName).completion : data;
    return {
      ok: true,
      status: response.status,
      durationMs,
      content: completion?.choices?.[0]?.message?.content?.slice(0, 500) ?? '',
      usage: data?.usage,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const axErr = error as AxiosError;
    return {
      ok: false,
      status: axErr.response?.status,
      durationMs,
      error: {
        name: axErr.name,
        message: axErr.message,
        status: axErr.response?.status,
        code: (axErr.code as string | undefined),
        values: error instanceof RefusedError ? error.values : undefined,
        body: axErr.response?.data,
        stack: axErr.stack,
      },
    };
  }
}

/**
 * Native-adapter test: run a minimal completion through the model's adapter
 * (Anthropic / Gemini / Claude subscription). These providers don't speak the
 * OpenAI wire protocol, so the SDK+axios cross-check doesn't apply — a single
 * adapter round-trip is the authoritative check.
 */
async function attemptViaAdapter(model: Model, apiKey: string, signal?: AbortSignal): Promise<ModelTestAttempt> {
  const started = Date.now();
  try {
    const adapter = getCompletionAdapter(model);
    const { completion } = await answerInTime(signal, inTime => adapter.createCompletion({
      model,
      apiKey,
      messages: [...TEST_MESSAGES],
      temperature: 0,
      maxTokens: normalizeMaxTokens(model.maxTokens),
      signal: inTime,
    }));
    const durationMs = Date.now() - started;

    const maybeError = (completion as { error?: { message?: string } } | undefined)?.error;
    if (maybeError) {
      return { ok: false, durationMs, error: { message: maybeError.message || 'Provider returned an error' } };
    }

    return {
      ok: true,
      status: 200,
      durationMs,
      content: completion.choices?.[0]?.message?.content?.slice(0, 500) ?? '',
      usage: completion.usage ? { ...completion.usage } : undefined,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    return {
      ok: false,
      durationMs,
      error: {
        name: error instanceof Error ? error.name : undefined,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        ...(error instanceof FleetModelError ? { fleet: error.text } : {}),
        ...(error instanceof RefusedError ? { code: error.code, values: error.values } : {}),
      },
    };
  }
}

/**
 * OpenRouter image/video models do not implement Chat Completions, and running
 * an actual media generation just to test a saved model would spend meaningful
 * credits. Validate the key with `/key`, then verify the model is present in
 * the matching dedicated media catalogue. This is non-billable and exercises
 * the same base URL + credential the real adapter will use.
 */
async function attemptOpenRouterMediaConnection(
  model: Model,
  apiKey: string,
  kind: OpenRouterMediaKind,
): Promise<ModelTestAttempt> {
  const started = Date.now();
  const base = (model.baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    ...(getProviderDefaultHeaders('openrouter') ?? {}),
  };
  try {
    const keyResponse = await axios.get(`${base}/key`, {
      headers,
      timeout: 60_000,
      validateStatus: () => true,
    });
    if (keyResponse.status < 200 || keyResponse.status >= 300) {
      const body = keyResponse.data?.error ?? keyResponse.data;
      return {
        ok: false,
        status: keyResponse.status,
        durationMs: Date.now() - started,
        error: {
          message: body?.message || `HTTP ${keyResponse.status}`,
          status: keyResponse.status,
          code: body?.code !== undefined ? String(body.code) : undefined,
          type: body?.type,
          headers: pickHeaders(keyResponse.headers as Record<string, unknown>),
          body,
        },
      };
    }

    const modelsResponse = await axios.get(`${base}/${kind}/models`, {
      headers,
      timeout: 60_000,
      validateStatus: () => true,
    });
    if (modelsResponse.status < 200 || modelsResponse.status >= 300) {
      const body = modelsResponse.data?.error ?? modelsResponse.data;
      return {
        ok: false,
        status: modelsResponse.status,
        durationMs: Date.now() - started,
        error: {
          message: body?.message || `HTTP ${modelsResponse.status}`,
          status: modelsResponse.status,
          code: body?.code !== undefined ? String(body.code) : undefined,
          type: body?.type,
          headers: pickHeaders(modelsResponse.headers as Record<string, unknown>),
          body,
        },
      };
    }
    const listed = Array.isArray(modelsResponse.data?.data) &&
      modelsResponse.data.data.some((candidate: { id?: unknown }) => candidate?.id === model.name);
    if (!listed) {
      return {
        ok: false,
        status: 404,
        durationMs: Date.now() - started,
        error: {
          message: `${model.name} is not listed by OpenRouter's ${kind} API.`,
          status: 404,
          code: 'media_model_not_found',
        },
      };
    }
    return {
      ok: true,
      status: 200,
      durationMs: Date.now() - started,
      content: `API key is valid and ${model.name} is available through /${kind}.`,
    };
  } catch (error) {
    const axErr = error as AxiosError;
    return {
      ok: false,
      status: axErr.response?.status,
      durationMs: Date.now() - started,
      error: {
        name: axErr.name,
        message: axErr.message,
        status: axErr.response?.status,
        code: axErr.code,
        body: axErr.response?.data,
        stack: axErr.stack,
      },
    };
  }
}

function buildDiagnosis(sdk: ModelTestAttempt, axiosAttempt: ModelTestAttempt, modelName: string): string {
  if (sdk.ok && axiosAttempt.ok) {
    return 'Both the SDK and axios reached the provider successfully. The model, key, and base URL are working.';
  }
  if (sdk.ok && !axiosAttempt.ok) {
    return 'The SDK succeeded but the axios cross-check failed. This is unusual; agents can still use the model. ' +
      `axios error: ${asSentence(axiosAttempt.error?.message, 'unknown')}.`;
  }
  if (!sdk.ok && axiosAttempt.ok) {
    if (looksLikeTransportError(sdk.error?.message)) {
      return 'The SDK failed with a transport error ("' + (sdk.error?.message ?? '') +
        '") while axios succeeded against the same endpoint and key. This is the keep-alive / "Premature close" ' +
        'connection-reuse bug, not a provider or key problem. Agents run with keep-alive off to avoid it.';
    }
    return 'The SDK failed but axios succeeded. Likely an SDK/transport issue rather than the provider or key. ' +
      `SDK error: ${asSentence(sdk.error?.message, 'unknown')}.`;
  }
  // Both failed.
  const status = sdk.error?.status ?? axiosAttempt.error?.status;
  // A used-up allowance comes first: a key or model-name hint after it only misleads.
  const limit = [sdk.error, axiosAttempt.error].find(looksLikeUsageLimit);
  if (limit) {
    const retry = limit.retryAfter ?? limit.headers?.['retry-after'];
    return `The provider says a usage or rate limit is reached: ${asSentence(limit.message, 'no details')}` +
      (retry ? ` (retry after ${retry}s)` : '') +
      '. Wait until the limit resets or use another model' +
      (modelName.endsWith(':free') ? '; OpenRouter ":free" models have a hard daily limit.' : '.');
  }
  if (status === 401 || status === 403) {
    return 'Both attempts failed with an auth error. The API key is missing, invalid, or lacks access to this model.';
  }
  if (status === 404) {
    return 'Both attempts returned 404. The model name is probably wrong for this provider/base URL.';
  }
  return 'Both the SDK and axios failed to reach the provider. ' +
    `SDK error: ${asSentence(sdk.error?.message, 'unknown')}; axios error: ${asSentence(axiosAttempt.error?.message, 'unknown')}. ` +
    'Check the base URL and network connectivity.';
}

/**
 * The caller resolves/decrypts the API key before running diagnostics, so it
 * never round-trips through the browser.
 */
interface ModelTestParams {
  modelName: string;
  baseUrl?: string;
  apiKey: string;
  provider?: string;
  adapter?: ModelAdapter;
  model?: Model;
  /** Ends when nobody waits for the result any more. */
  signal?: AbortSignal;
}

/**
 * Test the model's transport, then its production tool conversion and result
 * loop. The person asked for this test, so it also runs while Google has
 * suspended the computer's Antigravity sign-in, and when it works FLUJO uses
 * that sign-in again.
 */
export async function testModelConnection(params: ModelTestParams): Promise<ModelTestResult> {
  return runAntigravityRecheck(() => testModelConnectionNow(params));
}

async function testModelConnectionNow(params: ModelTestParams): Promise<ModelTestResult> {
  if (params.model?.ownerCredentialBinding !== undefined) {
    throw new Error('Owner-bound models require an authorized model-step transport.');
  }
  const model: Model = {
    ...params.model,
    id: params.model?.id ?? 'model-connection-test',
    name: params.modelName,
    ApiKey: '',
    baseUrl: params.baseUrl ?? params.model?.baseUrl,
    provider: (params.provider ?? params.model?.provider) as Model['provider'],
    adapter: params.adapter ?? params.model?.adapter,
  };
  model.adapter = resolveModelAdapter(model.provider, model.adapter);
  const result = await testModelTransports({
    ...params, model, adapter: model.adapter, provider: model.provider, baseUrl: model.baseUrl,
  });
  if (resolveOpenRouterMediaRoute(model).useMediaRoute) {
    result.tool = { ok: false, skipped: true, durationMs: 0, content: 'Dedicated image/video models do not support this tool-call test.' };
  } else if (!result.ok) {
    result.tool = { ok: false, skipped: true, durationMs: 0, content: 'Tool test skipped because the model connection failed.' };
  } else {
    result.tool = await testModelToolConnection(model, params.apiKey, params.signal);
    result.ok = result.tool.ok;
    result.diagnosis += result.tool.ok
      ? ' The FLUJO tool round-trip also passed.'
      : ` The connection works, but the FLUJO tool round-trip failed: ${result.tool.error?.message ?? 'unknown error'}`;
  }
  return result;
}

async function testModelTransports(params: ModelTestParams): Promise<ModelTestResult> {
  const { modelName, baseUrl, apiKey, provider, adapter, model, signal } = params;
  log.info('Testing model connection', { modelName, baseUrl, provider, adapter, hasApiKey: Boolean(apiKey) });

  const mediaRoute = model ? resolveOpenRouterMediaRoute(model) : { useMediaRoute: false as const };
  const adapterRoute = model ? describeCompletionAdapter(model) : undefined;

  if (mediaRoute.useMediaRoute && model) {
    const kind = (mediaRoute as { kind?: OpenRouterMediaKind }).kind ?? 'images';
    const sdk = await attemptOpenRouterMediaConnection(model, apiKey, kind);
    const axiosAttempt: ModelTestAttempt = {
      ok: false,
      skipped: true,
      durationMs: 0,
      content: 'n/a — dedicated OpenRouter media APIs are validated without starting a billable generation.',
    };
    const output = kind === 'videos' ? 'video' : 'image';
    const diagnosis = sdk.ok
      ? `Connected successfully. The API key is valid and the model is listed by OpenRouter's dedicated ${output} API. No billable generation was started.`
      : `OpenRouter ${output} API validation failed: ${asSentence(sdk.error?.message)}.`;
    return {
      ok: sdk.ok,
      model: modelName,
      baseUrl,
      provider,
      sdk,
      axios: axiosAttempt,
      diagnosis,
      adapterRoute,
      adapter: sdk,
    };
  }

  // Native SDKs and Azure need their own transport/auth conventions. Both
  // OpenAI HTTP protocols can use the independent SDK + axios cross-check.
  if (adapter && adapter !== 'openai' && adapter !== 'openai-responses' && model) {
    const antigravityRuntime = adapter === 'antigravity-cli' ? await inspectAntigravityRuntime() : undefined;
    const sdk: ModelTestAttempt = antigravityRuntime && !antigravityRuntime.verified
      ? { ok: false, durationMs: 0, error: { message: antigravityRuntime.problem?.message ?? 'FLUJO could not start a compatible Antigravity CLI. Check internet access and installation permissions, or repair the official agy installation, then retry.' } }
      : await attemptViaAdapter(model, apiKey, signal);
    const naAxios: ModelTestAttempt = {
      ok: false,
      skipped: true,
      durationMs: 0,
      content: 'Native SDK adapter; the axios cross-check applies only to OpenAI-compatible endpoints.',
    };
    const diagnosis = sdk.ok
      ? `Connected successfully via the ${adapter} adapter. The model and credentials are working.`
      : looksLikeUsageLimit(sdk.error)
        ? `The ${adapter} adapter reached a usage limit: ${asSentence(sdk.error?.message)}.`
      : `The ${adapter} adapter failed: ${asSentence(sdk.error?.message)}. ` +
        `Check the model name and the ${
        adapter === 'claude-cli'
          ? 'OAuth token (claude setup-token), or without one the `claude` login on the computer running FLUJO'
          : adapter === 'antigravity-cli'
            ? 'Gemini API key, or the Google sign-in of Antigravity in AI models (Sign in with Google)'
          : adapter === 'codex-cli'
            ? 'OpenAI API key (or run `codex login` for a ChatGPT plan and leave the key empty)'
            : 'API key'
      }.`;
    return {
      ok: sdk.ok,
      model: modelName,
      baseUrl,
      provider,
      sdk,
      axios: naAxios,
      diagnosis: antigravityRuntime ? `${diagnosis} Antigravity required ${antigravityRuntime.configuredVersion}; installed ${antigravityRuntime.installed ? 'yes' : 'no'}; compatibility verified ${antigravityRuntime.verified ? 'yes' : 'no'}; actual version ${antigravityRuntime.actualVersion ?? 'unavailable'}.` : diagnosis,
      ...(antigravityRuntime ? { antigravityRuntime } : {}),
      adapterRoute,
      adapter: sdk,
    };
  }

  // Run both transports in parallel — they are independent and this halves the
  // wait. Each fully captures its own outcome, so neither can fail the other.
  const [sdk, axiosAttempt] = await Promise.all([
    attemptViaSdk(modelName, baseUrl, apiKey, provider, adapter === 'openai-responses', signal),
    attemptViaAxios(modelName, baseUrl, apiKey, provider, adapter === 'openai-responses', signal),
  ]);

  const diagnosis = buildDiagnosis(sdk, axiosAttempt, modelName);

  const result: ModelTestResult = {
    ok: sdk.ok,
    model: modelName,
    baseUrl,
    provider,
    sdk,
    axios: axiosAttempt,
    diagnosis,
    adapterRoute,
    // Reuse the SDK attempt above rather than firing a third billable request.
    adapter: adapterRoute ? { ...sdk } : undefined,
  };

  log.info('Model connection test complete', { modelName, sdkOk: sdk.ok, axiosOk: axiosAttempt.ok });
  return result;
}
