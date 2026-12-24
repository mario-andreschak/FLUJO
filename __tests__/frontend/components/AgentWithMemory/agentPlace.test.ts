/** @jest-environment ./jest.environment.jsdom.cjs */
import { agentHref, agentPlace } from '@/frontend/components/AgentWithMemory/agentPlace';

const place = (query: string) => agentPlace(new URLSearchParams(query));

it.each([
  ['', { tab: 'overview' }],
  ['area=now', { tab: 'overview' }],
  ['area=overview', { tab: 'overview' }],
  ['area=setup', { tab: 'setup' }],
  ['area=setup&section=behaviors', { tab: 'setup', section: 'abilities' }],
  ['area=setup&section=apps', { tab: 'setup', section: 'apps' }],
  ['area=behaviors', { tab: 'setup', section: 'abilities' }],
  ['area=apps', { tab: 'setup', section: 'apps' }],
  ['area=improvements', { tab: 'setup', section: 'suggestions' }],
  ['area=settings', { tab: 'setup' }],
  ['area=settings&section=history', { tab: 'history' }],
  ['area=memory', { tab: 'memory' }],
  ['area=talk', { tab: 'history', section: 'chats' }],
  ['area=conversations', { tab: 'history', section: 'chats' }],
  ['area=work', { tab: 'tasks' }],
  ['area=tasks', { tab: 'tasks' }],
  ['area=activity', { tab: 'history' }],
  ['area=history', { tab: 'history' }],
  ['area=toString', { tab: 'overview' }],
  ['area=unknown', { tab: 'overview' }],
])('leads the old and new address ?%s to its place', (query, expected) => {
  expect(place(query)).toEqual(expected);
});

it('writes an address that leads back to the same place', () => {
  const href = agentHref('ada/1', { tab: 'tasks', section: 'work 1' });
  expect(href).toMatch(/^\/personas\/ada%2F1\?/);
  expect(place(href.split('?')[1])).toEqual({ tab: 'tasks', section: 'work 1' });
});
