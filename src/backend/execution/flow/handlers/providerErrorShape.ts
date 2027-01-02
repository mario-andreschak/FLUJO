// How provider and SDK errors become one readable error result for every completion attempt.
import { isConversationDurabilityError } from '@/backend/execution/flow/conversationPublicationError';
import {
  ModelCallResult,
} from '../types/modelHandler';
import { Result } from '../errors';
import { createModelError } from '../errorFactory';
import OpenAI from 'openai';
import {
  CodexInputLimitError,
} from '@/backend/services/model/adapters/codexInputCompaction';
import { isAntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { isAntigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { A2AModelError } from '@/backend/services/model/adapters/a2aAdapter';
import { FleetModelError } from '@/backend/services/model/adapters/fleetModelError';
import { endsByItself } from '@/backend/services/fleet/errors';
import { HostedCustomerRefusal } from '@/backend/services/security/hostedCustomer';
import {
  rethrowFlowExecutionAuthorityError,
} from '@/backend/execution/flow/executionAuthority';
import {
  classifyStatisticsError,
} from '@/backend/services/statistics';
import { propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/flow/execution/handlers/providerErrorShape');

/**
 * Normalize a provider error body into a detailed, human-readable message
 * plus structured detail fields.
 *
 * The same provider error shape reaches us two ways: when the provider
 * returns HTTP 200 with an `error` object in the body, and when the SDK
 * throws an `OpenAI.APIError` (whose `.error` is that same body). Both paths
 * call this so the extraction stays consistent. OpenRouter in particular
 * nests the real upstream reason under `metadata` — `raw` is usually a plain
 * human-readable string (occasionally a JSON string), and `provider_name` /
 * `retry_after_seconds` are the actionable bits. Requesty tags every error
 * body with `origin` ("router" = its own validation, "provider" = a relayed
 * upstream error) — surfaced in the message because it decides whether the
 * request was actually malformed or the upstream backend just rejected it.
 *
 * @param body       The provider error object (chatCompletion.error or APIError.error).
 * @param baseMessage Optional prefix (e.g. the SDK's "429 ..." message) to build on.
 */
export function extractProviderErrorDetails(
  body: unknown,
  baseMessage?: string
): {
  message: string;
  code?: unknown;
  type?: unknown;
  param?: unknown;
  retryAfter?: string;
  /** An answer that comes in pieces names its status only here. */
  status?: number;
  /** The provider says itself whether asking again helps. */
  transient?: boolean;
  providerError?: unknown;
} {
  const errorBody = body && typeof body === 'object'
    ? body as Record<string, unknown>
    : {};
  let message =
    baseMessage
    || (typeof errorBody.message === 'string' ? errorBody.message : undefined)
    || 'Provider returned an unspecified error in the response body.';

  // When a base message is supplied (SDK path), append the body's own message
  // if it adds something beyond the prefix.
  if (
    baseMessage &&
    typeof errorBody.message === 'string' &&
    errorBody.message &&
    !baseMessage.includes(errorBody.message)
  ) {
    message = `${baseMessage} - ${errorBody.message}`;
  }

  const meta = errorBody.metadata && typeof errorBody.metadata === 'object'
    ? errorBody.metadata as Record<string, unknown>
    : undefined;
  if (meta) {
    let rawMsg: string | undefined;
    if (typeof meta.raw === 'string') {
      try {
        const parsed = JSON.parse(meta.raw);
        const parsedRecord = parsed && typeof parsed === 'object'
          ? parsed as Record<string, unknown>
          : {};
        const parsedError = parsedRecord.error && typeof parsedRecord.error === 'object'
          ? parsedRecord.error as Record<string, unknown>
          : undefined;
        rawMsg = typeof parsedError?.message === 'string'
          ? parsedError.message
          : typeof parsedRecord.message === 'string'
            ? parsedRecord.message
            : meta.raw;
      } catch {
        rawMsg = meta.raw; // not JSON — use the string as-is
      }
    } else if (meta.raw && typeof meta.raw === 'object') {
      const raw = meta.raw as Record<string, unknown>;
      const nestedError = raw.error && typeof raw.error === 'object'
        ? raw.error as Record<string, unknown>
        : undefined;
      rawMsg = typeof nestedError?.message === 'string'
        ? nestedError.message
        : typeof raw.message === 'string' ? raw.message : undefined;
    }
    const upstreamParts: string[] = [];
    if (meta.provider_name) upstreamParts.push(String(meta.provider_name));
    if (rawMsg) upstreamParts.push(rawMsg);
    if (upstreamParts.length > 0) {
      message = `${message} (upstream: ${upstreamParts.join(': ')})`;
    }
  }

  // Requesty's origin tag: "router" vs "provider" (see doc comment above).
  if (typeof errorBody.origin === 'string' && errorBody.origin) {
    message = `${message} (origin: ${errorBody.origin})`;
  }

  return {
    message,
    code: errorBody.code,
    type: errorBody.type,
    param: errorBody.param,
    retryAfter: meta?.retry_after_seconds != null ? String(meta.retry_after_seconds) : undefined,
    status: typeof errorBody.status === 'number' ? errorBody.status : undefined,
    transient: typeof errorBody.transient === 'boolean' ? errorBody.transient : undefined,
    providerError: body,
  };
}

const ANTIGRAVITY_ERROR_TYPES: Readonly<Record<number, string>> = {
  401: 'authentication_error', 403: 'permission_error', 429: 'rate_limit_error',
};

/**
 * Both provider SDKs report a lost, refused or unknown address as "Connection
 * error." and keep the system's code (ECONNREFUSED, ENOTFOUND, ...) in `cause`.
 */
function connectionFailureCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !/^APIConnection/.test(error.constructor.name)) return undefined;
  for (let cause = error.cause, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (typeof code === 'string') return code;
  }
  return 'connection_error';
}

/** One response header of an SDK error: a fetch `Headers` (the OpenAI SDK since v5) or a plain record. */
function responseHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name) ?? undefined;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return entry && entry[1] !== undefined && entry[1] !== null ? String(entry[1]) : undefined;
}

type Failure = Extract<Result<ModelCallResult>, { success: false }>;

/**
 * Shape a thrown provider/SDK error into a standardized error Result. Shared
 * by every attempt of a completion call and the setup path, so cancellation,
 * OpenAI.APIError bodies, and unknown errors are all reported identically no
 * matter which attempt threw. `aborted` = the shared AbortController fired
 * (user Stop), reported as a clean cancellation rather than a provider failure.
 */
export function shapeCompletionError(
  error: unknown,
  modelId: string,
  aborted: boolean
): Failure {
  // A user cancellation aborted the in-flight call: whatever error shape the
  // SDK threw (OpenAI APIUserAbortError, DOMException AbortError, the Agent
  // SDK's teardown error, ...), report it as a clean cancellation — not a
  // provider failure.
  if (aborted) {
    log.info('Provider call aborted by user cancellation.', { modelId });
    return {
      success: false,
      error: createModelError('cancelled', 'Execution cancelled by user.', modelId),
    };
  }

  rethrowFlowExecutionAuthorityError(error);
  if (isConversationDurabilityError(error)) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status }) };
  }
  if (error instanceof CodexInputLimitError) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { inputCharacters: error.inputCharacters }) };
  }
  if (isAntigravitySignInError(error)) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status, type: 'permission_error', param: 'model' }) };
  }
  if (isAntigravityProblem(error)) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status, type: ANTIGRAVITY_ERROR_TYPES[error.status] ?? 'provider_error', param: 'model', transient: error.transient }) };
  }
  if (error instanceof FleetModelError) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status, fleet: error.text, transient: endsByItself(error.code) }) };
  }
  if (error instanceof A2AModelError) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status, transient: false }) };
  }
  if (error instanceof HostedCustomerRefusal) {
    return { success: false, error: createModelError(error.code, error.message, modelId,
      undefined, { status: error.status, type: 'permission_error', param: 'model' }) };
  }

  // Error diagnostics are deliberately metadata-only. Provider bodies,
  // messages, request URLs, headers, and stacks may contain credentials or
  // execution content and must never be passed to the logger.
  log.error('Provider completion failed', {
    modelId,
    errorClass: classifyStatisticsError(error),
    status: error instanceof OpenAI.APIError ? error.status : undefined,
    type: error instanceof OpenAI.APIError ? error.type : undefined,
    code: error instanceof OpenAI.APIError ? error.code : undefined,
  });

  // Handle API errors
  if (error instanceof OpenAI.APIError) {
    // The SDK's APIError.message is often terse (e.g. "429 Provider returned
    // error"). The real reason lives in the parsed response body
    // (error.error); extractProviderErrorDetails digs it out so the user
    // sees something actionable instead of a generic line.
    const body = 'error' in error ? error.error : undefined;
    const extracted = extractProviderErrorDetails(body, error.message);

    // Prefer the response header retry-after; fall back to the body's
    // metadata.retry_after_seconds (already surfaced by the helper).
    const retryAfter = responseHeader(error.headers, 'retry-after') ?? extracted.retryAfter;
    const rateLimitReset =
      responseHeader(error.headers, 'x-ratelimit-reset') ?? responseHeader(error.headers, 'x-ratelimit-reset-requests');

    const errorResult: Failure = {
      success: false,
      error: createModelError(
        'api_error',
        extracted.message,
        modelId,
        undefined,
        {
          status: error.status ?? extracted.status,
          transient: extracted.transient,
          // Prefer the body's values; fall back to the SDK's.
          type: extracted.type ?? error.type,
          code: extracted.code ?? error.code ?? connectionFailureCode(error),
          param: extracted.param ?? error.param,
          retryAfter,
          rateLimitReset: rateLimitReset !== undefined ? String(rateLimitReset) : undefined,
          // The full parsed provider body is the richest source of truth.
          providerError: extracted.providerError,
          // Include stack trace if available
          stack: error.stack
        }
      )
    };

    log.warn('Provider request failed', {
      modelId,
      status: error.status,
      code: extracted.code ?? error.code,
      type: extracted.type ?? error.type,
    });
    return errorResult;
  }

  // Handle other errors
  const errorResult: Failure = {
    success: false,
    error: createModelError(
      'unknown_error',
      error instanceof Error ? error.message : String(error),
      modelId,
      undefined,
      {
        status: propertyOf(error, 'status'),
        code: propertyOf(error, 'code') ?? connectionFailureCode(error),
        transient: propertyOf(error, 'transient'),
        retryAfter: responseHeader(propertyOf(error, 'headers'), 'retry-after'),
        // Include stack trace if available
        stack: error instanceof Error ? error.stack : undefined
      }
    )
  };

  log.warn('Provider request failed with an unclassified error', {
    modelId,
    errorClass: error instanceof Error ? error.name : typeof error,
  });
  return errorResult;
}
