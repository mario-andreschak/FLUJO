import { act, renderHook, waitFor } from '@testing-library/react';
import { useAbilities } from '@/frontend/components/mcp/page/useAbilities';
import { mcpService } from '@/frontend/services/mcp';

afterEach(() => jest.restoreAllMocks());

it('keeps what an app said before when it does not answer again, and forgets it for another app', async () => {
  const tools = jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [{ name: 'find', inputSchema: { type: 'object' } }] });
  jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [], resourceTemplates: [] });
  jest.spyOn(mcpService, 'listServerPrompts').mockResolvedValue({ prompts: [] });
  const { result, rerender } = renderHook(({ name, version }) => useAbilities(name, version), { initialProps: { name: 'mail', version: '1' } });
  await waitFor(() => expect(result.current.value?.tools).toHaveLength(1));

  tools.mockResolvedValue({ tools: [], error: 'No answer' });
  rerender({ name: 'mail', version: '2' });
  await waitFor(() => expect(result.current.value?.failed).toBe('No answer'));
  expect(result.current.value?.tools).toHaveLength(1);

  tools.mockResolvedValue({ tools: [] });
  await act(() => result.current.readAgain());
  await waitFor(() => expect(result.current.value?.tools).toHaveLength(0));

  tools.mockResolvedValue({ tools: [], error: 'No answer' });
  rerender({ name: 'search', version: '2' });
  await waitFor(() => expect(result.current.value).toMatchObject({ failed: 'No answer', tools: [] }));
});

it('counts only the tools an AI can use, as the list of apps does', async () => {
  const tool = (name: string, visibility?: string[]) => ({ name, inputSchema: { type: 'object' as const }, ...(visibility && { _meta: { ui: { visibility } } }) });
  jest.spyOn(mcpService, 'listServerTools').mockResolvedValue({ tools: [tool('find'), tool('ask', ['model']), tool('redraw', ['app'])] });
  jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [], resourceTemplates: [] });
  jest.spyOn(mcpService, 'listServerPrompts').mockResolvedValue({ prompts: [] });
  const { result } = renderHook(() => useAbilities('terminal', '1'));
  await waitFor(() => expect(result.current.value?.tools.map(({ name }) => name)).toEqual(['find', 'ask']));
});
