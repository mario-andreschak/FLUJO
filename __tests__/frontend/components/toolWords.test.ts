import { nameOfTool, sectionOfTool } from '@/frontend/components/Agents/steps/forms/toolWords';

const tool = (name: string, annotations?: Record<string, unknown>, title?: string) => ({
  name,
  title,
  inputSchema: { type: 'object' as const },
  annotations,
}) as any;

describe('the words for a tool', () => {
  it('uses the MCP display-name precedence', () => {
    expect(nameOfTool(tool('technical', { title: 'Legacy title' }, 'Friendly title'))).toBe('Friendly title');
    expect(nameOfTool(tool('technical', { title: 'Legacy title' }))).toBe('Legacy title');
    expect(nameOfTool(tool('technical'))).toBe('technical');
  });

  it('groups read-only, destructive-default, and additive tools according to MCP defaults', () => {
    expect(sectionOfTool(tool('read', { readOnlyHint: true, destructiveHint: true }))).toBe('readOnly');
    expect(sectionOfTool(tool('remove', { destructiveHint: true }))).toBe('destructive');
    expect(sectionOfTool(tool('legacy'))).toBe('destructive');
    expect(sectionOfTool(tool('create', { destructiveHint: false }))).toBe('otherChanges');
  });
});
