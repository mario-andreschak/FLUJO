/** @jest-environment node */
import type { NextRequest } from 'next/server';
import type { AppParts } from '@/shared/types/referenceSearch';

let letSlowAnswer: () => void;
const mockAnswers: Record<string, () => Promise<unknown>> = {
  slow: () => new Promise(resolve => { letSlowAnswer = () => resolve({ tools: [{ name: 'wait' }] }); }),
  files: async () => ({ tools: [{ name: 'read_file', description: 'Reads a file.\nAnd more.' }] }),
  broken: async () => { throw new Error('gone'); },
  empty: async () => ({ tools: [] }),
};
const mockListTools = jest.fn((app: string) => mockAnswers[app]());
const mockListResources = jest.fn(async (app: string, cursor?: string, _chat?: string) => {
  if (app !== 'files') return { resources: [] };
  return cursor ? { resources: [{ uri: 'file:///plan.md' }] } : { resources: [{ uri: 'file:///notes.md', name: 'notes.md' }], nextCursor: '2' };
});

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T): T => handler }));
jest.mock('@/backend/services/mcp/appUse', () => ({ appsForPeople: async () => new Map([['notForMe', { use: 'nothing' }]]) }));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: async () => [...['slow', 'files', 'broken', 'empty', 'stopped', 'notForMe'].map(name => ({ name })), { name: 'off', disabled: true }],
    getClient: (name: string) => name === 'stopped' ? undefined : {},
    listServerTools: (app: string) => mockListTools(app),
    listServerResources: (app: string, cursor?: string, chat?: string) => mockListResources(app, cursor, chat),
  },
}));

import { GET } from '@/app/api/reference-search/apps/route';

it('tells what each connected app can do as soon as it answers, and asks no app that is stopped or not for this person', async () => {
  const response = await GET(new Request('http://localhost:4200/api/reference-search/apps?conversationId=chat-1', {
    headers: { host: 'localhost:4200' },
  }) as unknown as NextRequest);
  const lines = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const next = async () => {
    const { value } = await lines.read();
    return value && JSON.parse(value) as AppParts;
  };
  expect(await next()).toEqual({ app: 'files', parts: [
    { kind: 'tool', id: 'read_file', name: 'read_file', about: 'Reads a file.' },
    { kind: 'resource', id: 'file:///notes.md', name: 'notes.md' },
    { kind: 'resource', id: 'file:///plan.md', name: 'file:///plan.md' },
  ] });
  letSlowAnswer();
  expect(await next()).toEqual({ app: 'slow', parts: [{ kind: 'tool', id: 'wait', name: 'wait' }] });
  expect(await next()).toBeUndefined();
  expect(mockListTools.mock.calls.flat()).toEqual(['slow', 'files', 'broken', 'empty']);
  expect(new Set(mockListResources.mock.calls.map(([, , chat]) => chat))).toEqual(new Set(['chat-1']));
});
