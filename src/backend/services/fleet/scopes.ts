import type { FleetScope } from '@/shared/types/fleet';
import { FleetError } from './errors';

/**
 * What another machine may reach on this FLUJO with each scope (docs/features/fleet.md, "Scopes"). The first rule
 * whose method and path match decides; a path no rule names is reachable only with `impersonate` (the whole UI).
 *
 * Patterns: an exact path, `*` for one path segment, `/**` at the end for the path itself and everything below it.
 * Peer-facing routes another part of Fleet adds must get a line here, or linked machines cannot call them.
 */
export interface FleetScopeRule {
  /** Upper-case methods, or `*` for every method. */
  methods: readonly string[] | '*';
  pattern: string;
  scope: FleetScope;
}

/** What the page Machines calls each scope. */
export const SCOPE_NAMES: Record<FleetScope, string> = {
  read: 'See what it has',
  chat: 'Chat',
  models: 'Use AI models',
  tools: 'Use apps',
  manage: 'Change settings',
  operate: 'Run agents and teams',
  logins: 'Copy logins',
  impersonate: 'Open it in a browser',
};

const READS = ['GET', 'HEAD'] as const;
const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

export const FLEET_SCOPE_RULES: readonly FleetScopeRule[] = Object.freeze([
  // chat: a member of another machine's team runs its turns here, and its board tools reach home. These come
  // before the general `/api/ultrateam` rules, which would read them as `read` or `operate`.
  { methods: '*', pattern: '/api/ultrateam/remote/**', scope: 'chat' },
  { methods: ['POST'], pattern: '/api/ultrateam/*/members/*/board', scope: 'chat' },
  // read: card, state, resource names, offers and swarms
  { methods: READS, pattern: '/api/fleet/local/describe', scope: 'read' },
  { methods: READS, pattern: '/api/fleet/offers', scope: 'read' },
  { methods: READS, pattern: '/api/ultrateam/models', scope: 'read' },
  { methods: READS, pattern: '/api/ultrateam/**', scope: 'read' },
  // A machine's new card when its addresses change, and which addresses this machine knows for a machine named by id
  { methods: ['GET', 'HEAD', 'POST'], pattern: '/api/fleet/reach/card', scope: 'read' },
  // models: OpenAI- and Anthropic-style model calls
  { methods: READS, pattern: '/v1/models', scope: 'models' },
  { methods: ['GET', 'POST'], pattern: '/v1/chat/completions', scope: 'models' },
  { methods: ['POST'], pattern: '/v1/responses', scope: 'models' },
  { methods: ['POST'], pattern: '/v1/responses/*/cancel', scope: 'models' },
  { methods: ['POST'], pattern: '/v1/messages', scope: 'models' },
  { methods: ['POST'], pattern: '/v1/messages/count_tokens', scope: 'models' },
  // chat: start, read and continue chats and agent runs
  { methods: '*', pattern: '/v1/chat/**', scope: 'chat' },
  { methods: READS, pattern: '/v1/flows/*/readiness', scope: 'chat' },
  { methods: '*', pattern: '/v1/tasks/**', scope: 'chat' },
  { methods: '*', pattern: '/api/chat/attachments', scope: 'chat' },
  { methods: '*', pattern: '/api/chat/attachments/*', scope: 'chat' },
  { methods: '*', pattern: '/api/approvals/**', scope: 'chat' },
  { methods: '*', pattern: '/api/human-tasks/**', scope: 'chat' },
  { methods: ['GET', 'POST'], pattern: '/api/needs-you/**', scope: 'chat' },
  { methods: READS, pattern: '/api/runs/active', scope: 'chat' },
  // tools: tool servers through the MCP proxy and the flows server
  { methods: '*', pattern: '/mcp-proxy/**', scope: 'tools' },
  { methods: '*', pattern: '/mcp-flows/**', scope: 'tools' },
  // operate: swarms (reading them is `read` above), and the FACTORY fleets the machine shows on its Fleet map
  { methods: WRITES, pattern: '/api/ultrateam/**', scope: 'operate' },
  { methods: ['POST'], pattern: '/api/fleet/swarms/*/action', scope: 'operate' },
  // operate: the machine that manages this one says where its provider reaches it now (checked before use)
  { methods: ['POST'], pattern: '/api/fleet/reach/address', scope: 'operate' },
  // logins: stored keys and the environment that holds them, and fresh Codex logins sent back home
  { methods: '*', pattern: '/api/env', scope: 'logins' },
  { methods: ['POST'], pattern: '/api/fleet/logins/codex', scope: 'logins' },
  // manage: models, tool servers, agents, personas, meetings, settings, and copies sent by Fleet
  { methods: ['POST'], pattern: '/api/fleet/receive', scope: 'manage' },
  { methods: ['POST'], pattern: '/api/fleet/receive/in-step', scope: 'manage' },
  { methods: ['POST'], pattern: '/api/fleet/remove', scope: 'manage' },
  // manage: a FLUJO that may change this machine introduces it to its other machines and gives it its name (#1945, #1946)
  { methods: ['POST'], pattern: '/api/fleet/introductions/*', scope: 'manage' },
  { methods: ['PATCH'], pattern: '/api/fleet/this', scope: 'manage' },
  { methods: '*', pattern: '/api/model', scope: 'manage' },
  // One segment only: `/api/model/<id>`, `/subscriptions`, `/allowance`, `/provider`, `/test`. Antigravity sign-in
  // (`/api/model/antigravity/**`) is left to `impersonate`: its login is never handled for another machine.
  { methods: '*', pattern: '/api/model/*', scope: 'manage' },
  { methods: '*', pattern: '/api/mcp/servers/**', scope: 'manage' },
  { methods: '*', pattern: '/api/mcp/test-connection/**', scope: 'manage' },
  { methods: '*', pattern: '/api/flow/**', scope: 'manage' },
  { methods: '*', pattern: '/v1/personas/**', scope: 'manage' },
  { methods: '*', pattern: '/v1/persona-drafts/**', scope: 'manage' },
  { methods: '*', pattern: '/v1/roles/**', scope: 'manage' },
  { methods: '*', pattern: '/v1/meetings/**', scope: 'manage' },
  { methods: '*', pattern: '/api/planned-executions/**', scope: 'manage' },
  { methods: '*', pattern: '/api/workflow-commands', scope: 'manage' },
  { methods: '*', pattern: '/api/storage', scope: 'manage' },
  { methods: '*', pattern: '/api/tool-result-limit', scope: 'manage' },
  { methods: '*', pattern: '/api/agent-capacity', scope: 'manage' },
]);

/** Paths no fleet call may reach, whatever the scopes: the protocol itself. */
const NEVER = /^\/api\/fleet\/protocol(?:\/|$)/;

const segmentsOf = (path: string) => path.split('/').slice(1);
const RULES = FLEET_SCOPE_RULES.map(({ methods, pattern, scope }) => {
  const segments = segmentsOf(pattern);
  const deep = segments.at(-1) === '**';
  return { methods, scope, deep, fixed: deep ? segments.slice(0, -1) : segments };
});

function matches({ deep, fixed }: (typeof RULES)[number], pathSegments: readonly string[]): boolean {
  if (deep ? pathSegments.length < fixed.length : pathSegments.length !== fixed.length) return false;
  return fixed.every((segment, index) => segment === '*' ? pathSegments[index] !== '' : segment === pathSegments[index]);
}

/**
 * Normalizes a path a peer asked for, the way the loopback call will send it: dot segments resolved, no host, no
 * encoded slashes or dots left that could reach a different route than the one checked.
 */
export function normalizeFleetPath(path: string): string {
  const invalid = () => FleetError.of('INVALID_REQUEST', 'A fleet call needs a plain path on the other machine.', { detail: path.slice(0, 200) });
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f]/.test(path)) throw invalid();
  let url: URL;
  try {
    url = new URL(path, 'http://fleet.invalid');
  } catch {
    throw invalid();
  }
  if (url.origin !== 'http://fleet.invalid' || url.pathname.startsWith('//') || /%(?:2f|5c|2e)/i.test(url.pathname)) throw invalid();
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  return `${pathname}${url.search}`;
}

/** The scope a call needs, or `null` when only `impersonate` reaches it. */
export function requiredScope(method: string, path: string): FleetScope | null {
  const pathname = normalizeFleetPath(path).split('?')[0];
  if (NEVER.test(pathname)) return null;
  const upper = method.toUpperCase();
  const segments = segmentsOf(pathname);
  const rule = RULES.find(entry => (entry.methods === '*' || entry.methods.includes(upper)) && matches(entry, segments));
  return rule?.scope ?? null;
}

const AI_WORK: readonly (FleetScope | null)[] = ['chat', 'models', 'tools', 'operate'];

/** Whether a fleet call sets an AI, a tool or a team to work here, unlike a person's own click in the opened machine. */
export function startsAiWork(request: Pick<Request, 'method' | 'url'>): boolean {
  const { pathname, search } = new URL(request.url);
  return AI_WORK.includes(requiredScope(request.method, pathname + search));
}

/** Throws SCOPE_DENIED naming the scope the call would need. */
export function assertFleetScope(method: string, path: string, granted: readonly FleetScope[]): void {
  const pathname = normalizeFleetPath(path).split('?')[0];
  if (NEVER.test(pathname)) {
    throw FleetError.of('SCOPE_DENIED', 'Fleet protocol calls cannot be sent through another fleet call.', { detail: pathname });
  }
  const needed = requiredScope(method, path);
  if (needed && granted.includes(needed)) return;
  if (granted.includes('impersonate')) return;
  const scope = needed ?? 'impersonate';
  throw FleetError.of('SCOPE_DENIED', `This connection does not allow "${SCOPE_NAMES[scope]}" on that machine.`, {
    detail: `${method.toUpperCase()} ${pathname} needs the "${scope}" scope.`,
    action: `On that machine, open Machines and allow "${SCOPE_NAMES[scope]}" for this machine.`,
  });
}
