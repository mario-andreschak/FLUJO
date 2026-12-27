/**
 * DELETE /api/flow/{id} with the person's choices (#1389): the same lock and
 * local-access checks as the pages whose records the delete changes.
 */
import { NextRequest } from 'next/server';
import { readDeletedHeader } from '@/shared/types/trash';
import type { FlowUsage } from '@/shared/types/flow/flowUsage';

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <T>(handler: T) => handler,
}));
const mockUnlocked = jest.fn(async (): Promise<Response | null> => null);
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: () => mockUnlocked() }));
jest.mock('@/backend/services/sharedItems/guard', () => ({
  ...jest.requireActual('@/backend/services/sharedItems/guard'),
  currentSharedEditor: jest.fn(async () => null),
}));
const mockFindUsage = jest.fn();
const mockDelete = jest.fn();
jest.mock('@/backend/services/flow/flowDeletion', () => ({
  ...jest.requireActual('@/backend/services/flow/flowDeletion'),
  findFlowUsage: (...args: unknown[]) => mockFindUsage(...args),
  deleteFlowAndMoveUses: (...args: unknown[]) => mockDelete(...args),
}));

import { DELETE } from '@/app/api/flow/[id]/route';

const ctx = { params: Promise.resolve({ id: 'f1' }) };
const fromOtherSite = { host: 'localhost:4200', origin: 'https://evil.example' };

function request(body?: unknown, headers: Record<string, string> = { host: 'localhost:4200' }): NextRequest {
  return new NextRequest('http://localhost:4200/api/flow/f1', {
    method: 'DELETE',
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const usedByPersona: FlowUsage = {
  flowId: 'f1',
  flowName: 'Research',
  uses: [{ key: 'persona:jim:core', place: { kind: 'persona-core', personaId: 'jim', personaName: 'Jim' }, canRemove: true, removePauses: true }],
  copySources: [],
};
const usedByPersonaAutomation: FlowUsage = {
  flowId: 'f1',
  flowName: 'Research',
  uses: [{
    key: 'automation:a1:checks',
    place: { kind: 'automation', executionId: 'a1', automationName: 'Inbox', role: 'checks', personaControlled: true },
    canRemove: true,
    removePauses: false,
  }],
  copySources: [],
};
const plan = { plan: { choices: { 'persona:jim:core': { replaceWith: 'f2' } } } };

beforeEach(() => {
  mockFindUsage.mockReset();
  mockDelete.mockReset();
  mockUnlocked.mockReset().mockResolvedValue(null);
});

const deleted = { trashId: 'trash-flow', runningChats: 2, needsReplacement: 1, needsReplacementNames: ['Über'] };

it('deletes a flow that is in use without asking and says what that did', async () => {
  mockDelete.mockResolvedValue({ status: 'deleted', deleted });

  const response = await DELETE(request(undefined, fromOtherSite), ctx);

  expect(response.status).toBe(204);
  expect(readDeletedHeader(response.headers)).toEqual(deleted);
  expect(mockDelete).toHaveBeenCalledWith('f1', null, null);
});

it('answers 409 with every place when the choices no longer cover them', async () => {
  mockFindUsage.mockResolvedValue(usedByPersona);
  mockDelete.mockResolvedValue({ status: 'in-use', usage: usedByPersona, changed: false });

  const response = await DELETE(request(plan), ctx);

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toMatchObject({
    code: 'FLOW_IN_USE',
    usage: usedByPersona,
    error: expect.stringContaining('Persona "Jim"'),
  });
});

it('carries out the choices and reports what changed', async () => {
  mockFindUsage.mockResolvedValue(usedByPersona);
  const summary = { personas: ['Jim'], pausedPersonas: [], automations: [], turnedOffAutomations: [], flows: [] };
  mockDelete.mockResolvedValue({ status: 'deleted', deleted, summary });

  const response = await DELETE(request(plan), ctx);

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ deleted: true, summary });
  expect(mockDelete).toHaveBeenCalledWith('f1', plan.plan, null);
});

it('changes Personas only for a request from this computer, like the Persona pages', async () => {
  mockFindUsage.mockResolvedValue(usedByPersona);

  const response = await DELETE(request(plan, fromOtherSite), ctx);

  expect(response.status).toBe(403);
  expect(mockDelete).not.toHaveBeenCalled();
});

it('changes Persona automations only from this computer itself', async () => {
  mockFindUsage.mockResolvedValue(usedByPersonaAutomation);

  const response = await DELETE(request({ plan: { choices: { 'automation:a1:checks': { remove: true } } } }, { host: 'flujo.lan:4200' }), ctx);

  expect(response.status).toBe(403);
  expect(mockDelete).not.toHaveBeenCalled();
});

it('refuses unreadable choices and keeps the encryption lock first', async () => {
  const bad = await DELETE(request({ plan: { choices: { 'persona:jim:core': { replaceWith: 42 } } } }), ctx);
  expect(bad.status).toBe(400);
  expect(mockDelete).not.toHaveBeenCalled();

  mockUnlocked.mockResolvedValue(new Response(null, { status: 423 }));
  expect((await DELETE(request(plan), ctx)).status).toBe(423);
  expect(mockFindUsage).not.toHaveBeenCalled();
});

it.each([undefined, plan])('says the real reason why a flow could not be deleted, with the choices %j', async (body) => {
  mockFindUsage.mockResolvedValue(usedByPersona);
  mockDelete.mockResolvedValue({ status: 'refused', error: 'The disk is full.', code: 'disk-full' });

  const response = await DELETE(request(body), ctx);

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({ error: 'The disk is full.', code: 'disk-full' });
});
