/**
 * Shared helpers for the Flow REST routes.
 *
 * This file is intentionally NOT named `route.ts`, so Next.js treats it as a plain
 * module rather than a route handler.
 */

import { AgentNotReadableError } from '@/backend/services/flow/agentNotReadable';
import { brokeOff } from '@/app/api/_brokeOff';
import { refusalOf } from '@/shared/refusal';

/**
 * Build a JSON Response with the given status code.
 */
export function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** The answer to a request that broke off. An agent that could not be read is told apart from one that is gone (404). */
export function failed(error: unknown): Response {
  return error instanceof AgentNotReadableError
    ? json(refusalOf(error), 503)
    : brokeOff(error, 'Internal server error');
}
