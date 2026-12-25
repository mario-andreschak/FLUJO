import { panelRoute } from '@/frontend/components/AvatarWorld/AvatarPanelBridge';
import { chatAddress, newChatWithAi } from '@/frontend/utils/chatAddresses';
describe('trusted avatar panel routing', () => {
  it('keeps ordinary Flujo panel navigation in the current workspace', () => {
    expect(panelRoute('/flows?flowId=agent&mode=edit', 'http://localhost:4200', 'mine')).toBe('/flows?flowId=agent&mode=edit&workspace=mine&avatarEmbed=1');
    expect(panelRoute('/personas/persona-1', 'http://localhost:4200', 'mine')).toContain('workspace=mine');
  });
  it('opens a new chat, and nothing else with the address of Start before it', () => {
    expect(panelRoute(chatAddress(), 'http://localhost:4200', 'mine')).toBe('/?workspace=mine&avatarEmbed=1');
    expect(panelRoute(newChatWithAi('claude'), 'http://localhost:4200', 'mine')).toBe('/?ai=claude&workspace=mine&avatarEmbed=1');
    expect(panelRoute('/api/flow', 'http://localhost:4200', 'mine')).toBeNull();
  });
  it.each(['https://external.example/', '//external.example/models', '/models?workspace=another', '/api/env?includeSecrets=true', '/world', '/models\\outside', '/models\n'])('rejects cross-origin, cross-workspace, and non-panel destinations: %s', path => {
    expect(panelRoute(path, 'http://localhost:4200', 'mine')).toBeNull();
  });
});
