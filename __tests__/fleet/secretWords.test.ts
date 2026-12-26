/** What a copy calls a key is English on its way; every name `copyShape.ts` can give has words in the person's language (#1917). */
import { shapeModel, shapeServer } from '@/backend/services/fleet/copyShape';
import { secretWords } from '@/frontend/components/Fleet/secretWords';
import type { Translator } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';

const secret = (value: string) => ({ value, metadata: { isSecret: true } });
const model = {
  id: 'm', name: 'gpt', ApiKey: 'sk-1', baseUrl: 'https://me:pw@ai.example/v1', ownerCredentialBinding: {},
} as unknown as Model;
const server = {
  name: 'notes', transport: 'stdio', serverUrl: 'https://me:pw@notes.example/mcp', env: { TOKEN: secret('a') }, headers: { Auth: secret('b') },
  launch: { env: { START: secret('c') } }, oauthClientSecret: 'd', oauthTokens: { access_token: 'e' },
} as unknown as MCPServerConfig;

it.each([true, false])('names every key in German (with keys: %s)', async withSecrets => {
  const shaped = [await shapeModel(model, withSecrets), await shapeServer(server, withSecrets)];
  const names = shaped.flatMap(({ secrets, leftOut }) => [...secrets, ...leftOut]);
  expect(names).toHaveLength(9);
  const german: Translator = (key, values) => translate('de', key, values);
  expect(names.filter(name => secretWords(name, german) === name)).toEqual([]);
});
