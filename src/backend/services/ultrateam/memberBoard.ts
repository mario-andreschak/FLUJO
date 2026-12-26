import type { FleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { fleetProblem } from '@/backend/services/fleet/errors';
import type { FleetProblem } from '@/shared/types/fleet';
import { callMemberBoardTool, runningTurnMachine, withUltrateamBoard } from './teamRunner';
import { loadUltrateam } from './teamStore';

/**
 * The home side of a member on another machine (#1889): its board tools as a
 * small MCP endpoint (JSON-RPC `initialize`, `tools/list`, `tools/call`) at
 * `/api/ultrateam/[teamId]/members/[member]/board`. Only the linked machine the
 * member runs on (or, until it ends, the one its running turn started on) may
 * call it, and only as that member: every call runs under the member's own
 * board name, exactly like the tools of a member on this machine.
 */

type JsonRpcId = string | number | null;

export interface BoardAnswer {
  status: number;
  body: { jsonrpc: '2.0'; id: JsonRpcId; result?: unknown; error?: { code: number; message: string }; problem?: FleetProblem };
}

const PROTOCOL_VERSION = '2025-06-18';

function refuse(id: JsonRpcId, status: number, problem: FleetProblem): BoardAnswer {
  return { status, body: { jsonrpc: '2.0', id, error: { code: -32001, message: problem.message }, problem } };
}

function rpcError(id: JsonRpcId, code: number, message: string): BoardAnswer {
  return { status: 200, body: { jsonrpc: '2.0', id, error: { code, message } } };
}

export async function answerMemberBoard(principal: FleetPrincipal | null, teamId: string, name: string, input: unknown): Promise<BoardAnswer> {
  const call = (input && typeof input === 'object' ? input : {}) as { id?: JsonRpcId; method?: unknown; params?: { name?: unknown; arguments?: unknown } };
  const id = typeof call.id === 'string' || typeof call.id === 'number' ? call.id : null;
  if (!principal) {
    return refuse(id, 403, fleetProblem('SCOPE_DENIED', 'Only the connected machine this member runs on may use its board tools.'));
  }
  const record = await loadUltrateam(teamId);
  const member = record?.members.find((candidate) => candidate.name === name);
  if (!record || !member) return refuse(id, 404, fleetProblem('INVALID_REQUEST', 'This team has no such member.'));
  // A member moved while its turn runs keeps that turn on the old machine, which may still use the board until it ends.
  if (member.machineId !== principal.peerId && runningTurnMachine(teamId, name) !== principal.peerId) {
    return refuse(id, 403, fleetProblem('SCOPE_DENIED', `${name} does not run on the machine that asked.`, {
      action: 'The member was moved to another machine; its next turn runs there.',
    }));
  }
  if (!['working', 'paused'].includes(record.status)) return rpcError(id, -32002, 'The team is not at work anymore; nothing on its board can change.');
  if (member.retired) return rpcError(id, -32002, `${name} left the team.`);
  if (call.method === 'initialize') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'flujo-ultrateam-board', version: '1' }, capabilities: { tools: {} } } } };
  }
  if (call.method === 'tools/list') {
    const tools = await withUltrateamBoard(teamId, async (team) => (await team.member(name).about()).tools);
    return { status: 200, body: { jsonrpc: '2.0', id, result: { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) } } };
  }
  if (call.method === 'tools/call') {
    const toolName = typeof call.params?.name === 'string' ? call.params.name : '';
    if (!toolName) return rpcError(id, -32602, 'tools/call needs the tool\'s name.');
    const args = call.params?.arguments && typeof call.params.arguments === 'object' ? call.params.arguments as Record<string, unknown> : {};
    try {
      const data = await withUltrateamBoard(teamId, (team) => callMemberBoardTool(teamId, team.member(name), toolName, args));
      return { status: 200, body: { jsonrpc: '2.0', id, result: {
        content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data ?? null) }],
        ...(data && typeof data === 'object' ? { structuredContent: data } : {}),
      } } };
    } catch (error) {
      return { status: 200, body: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true } } };
    }
  }
  if (typeof call.method === 'string' && call.method.startsWith('notifications/')) return { status: 200, body: { jsonrpc: '2.0', id, result: {} } };
  return rpcError(id, -32601, `Unknown method ${String(call.method)}.`);
}
