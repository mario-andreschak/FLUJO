import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { acquireLease, endsDuringCalls, wasEndedDuringCalls, type LeaseBackend } from '@/backend/services/mcp/mcpLeasePool';

const callOn = async (client: Client) => {
  const answer = async () => ({ success: true });
  const backend: LeaseBackend = {
    getClient: () => client, isServerDisabled: async () => false, connectServer: answer, disconnectServer: answer,
  };
  const { lease } = await acquireLease(backend, 'notes');
  if (!lease) throw new Error('The app should be free.');
  return lease;
};

it('gives an app that is ended during a call a moment to finish, and whoever called it can learn why', async () => {
  const client = {} as Client;
  expect(endsDuringCalls(client)).toBeUndefined();
  expect(wasEndedDuringCalls(client)).toBe(false);

  const call = await callOn(client);
  expect(endsDuringCalls(client)).toEqual({ gracePeriodMs: 2_000, killEscalationMs: 2_000 });
  call.release();
  expect(wasEndedDuringCalls(client)).toBe(true);
  expect(endsDuringCalls(client)).toBeUndefined();
});
