import { previewPackageGlobals, previewPackageSecrets, resolveDependencies } from '@/backend/services/packages/buildPackage';
import { wordsOfKey } from '@/frontend/components/Packages/wordsOfKey';
import type { Translator } from '@/frontend/i18n/core';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';

const t = ((key: string, values: object) => [key, ...new Set(Object.values(values))].join(' | ')) as unknown as Translator;

it('has words of the person for every sentence FLUJO writes about a key', () => {
  const agent = {
    id: 'a', name: 'Report', edges: [],
    nodes: [{ id: 'n', type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: 'Write', properties: { promptTemplate: 'Ask {{secret.SECRET_BOSS}} in ${global:CITY}' } } }],
  } as unknown as Flow;
  const ai = { id: 'm', name: 'gpt-5', displayName: 'My "best" AI', provider: 'openai', ApiKey: 'sk-1' } as Model;
  const app = {
    name: 'mail', transport: 'streamable', serverUrl: 'https://mail.example/mcp', source: { type: 'remote' }, disabled: false, autoApprove: [],
    headers: { Authorization: { value: 'x', metadata: { isSecret: true } } },
  } as unknown as MCPServerConfig;
  const all = { flows: [agent], models: [ai], mcpServers: [app], plannedExecutions: [] };
  const chosen = resolveDependencies({ flowIds: ['a'], modelIds: ['m'], mcpServerNames: ['mail'] }, all);
  expect(previewPackageSecrets(chosen, all).map(({ description }) => wordsOfKey(description, t))).toEqual([
    'packages.key.ai | My "best" AI', 'packages.key.app | Authorization | mail', 'packages.key.text | SECRET_BOSS',
  ]);
  expect(previewPackageGlobals(chosen, all).map(({ description }) => wordsOfKey(description, t))).toEqual([undefined]);
  expect(wordsOfKey('Ask Anna for it', t)).toBe('Ask Anna for it');
});
