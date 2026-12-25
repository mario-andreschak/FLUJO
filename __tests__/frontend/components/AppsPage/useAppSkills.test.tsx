import { act, renderHook, waitFor } from '@testing-library/react';
import { useAppSkills } from '@/frontend/components/mcp/page/useAppSkills';
import { mcpService } from '@/frontend/services/mcp';
import type { McpServerSkillsResult } from '@/shared/types/mcp';

const skill = (name: string) => ({
  uri: `skill://${name}/SKILL.md`, frontmatter: { name, description: name }, resources: 'dynamic' as const,
});
const page = (name: string, nextCursor?: string): McpServerSkillsResult =>
  ({ resultType: 'complete', availability: 'available', serverName: 'notes', skills: [skill(name)], nextCursor });

afterEach(() => jest.restoreAllMocks());

it('shows what was found while more arrives, and stops asking once the page is closed', async () => {
  const answers: ((page: McpServerSkillsResult) => void)[] = [];
  const list = jest.spyOn(mcpService, 'listServerSkills')
    .mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
  const { result, unmount } = renderHook(() => useAppSkills('notes'));
  const names = () => result.current.skills.map(({ frontmatter }) => frontmatter.name);

  for (const count of [1, 2, 3]) {
    await waitFor(() => expect(list).toHaveBeenCalledTimes(count));
    await act(async () => answers[count - 1](page(`skill-${count}`, String(count))));
    expect(names()).toHaveLength(count);
  }
  await waitFor(() => expect(list).toHaveBeenCalledTimes(4));

  unmount();
  expect(list.mock.calls.at(-1)?.[2]?.aborted).toBe(true);
  await act(async () => answers[3](page('skill-4', '4')));
  expect(list).toHaveBeenCalledTimes(4);
});

it('ends when a page brings nothing new, and says what went wrong beside what was found', async () => {
  const list = jest.spyOn(mcpService, 'listServerSkills').mockResolvedValue(page('same', 'again'));
  const { result, rerender } = renderHook(({ name }) => useAppSkills(name), { initialProps: { name: 'notes' } });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.skills).toHaveLength(1));

  list.mockResolvedValueOnce(page('first', 'more')).mockResolvedValueOnce({ ...page('x'), skills: [], error: 'No answer' });
  rerender({ name: 'other' });
  await waitFor(() => expect(result.current).toMatchObject({ failed: 'No answer', skills: [{ frontmatter: { name: 'first' } }] }));
});
