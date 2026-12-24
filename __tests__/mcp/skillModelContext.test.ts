import {
  formatMcpSkillModelContext,
  loadApprovedMcpSkillSelections,
  parseMcpSkillSelections,
  withMcpSkillModelContext,
} from '@/backend/services/mcp/skillModelContext';
import {
  MCP_SKILLS_SUPPORTED_REVISION,
  type McpLoadedSkill,
  type McpSkillDigest,
} from '@/shared/types/mcp';
import type { FlujoChatMessage } from '@/shared/types/chat';

const DIGEST = `sha256:${'a'.repeat(64)}` as McpSkillDigest;
const selection = {
  serverName: 'skills-server',
  skillUri: 'skill://pdf-skill/SKILL.md',
  manifestDigest: DIGEST,
};

const loadedSkill: McpLoadedSkill = {
  identity: {
    serverName: selection.serverName,
    skillUri: selection.skillUri,
  },
  protocolRevision: MCP_SKILLS_SUPPORTED_REVISION,
  entry: {
    uri: selection.skillUri,
    frontmatter: {
      name: 'pdf-skill',
      description: 'Process PDF files',
    },
    resources: [{
      uri: selection.skillUri,
      digest: DIGEST,
      size: 7,
    }],
  },
  manifest: {
    uri: selection.skillUri,
    digest: DIGEST,
    size: 7,
    text: 'content',
    verified: true,
  },
  resources: [{
    uri: selection.skillUri,
    digest: DIGEST,
    size: 7,
    text: 'content',
    verified: true,
  }],
  verification: 'sha256',
  trust: 'untrusted-external-content',
};

const mockWriteRunResource = jest.fn();
jest.mock('@/backend/services/runResources', () => ({ writeRunResource: (...args: unknown[]) => mockWriteRunResource(...args) }));
const mockLoadVerifiedSkill = jest.fn();
jest.mock('@/backend/services/mcp/index', () => ({ mcpService: { loadVerifiedSkill: (...args: unknown[]) => mockLoadVerifiedSkill(...args) } }));

describe('MCP Skill model context', () => {
  it('takes any number of Skills of any size: each SKILL.md whole, and what does not fit as files the AI opens', async () => {
    const selections = Array.from({ length: 30 }, (_, index) => ({ ...selection, skillUri: `skill://skill-${index}/SKILL.md` }));
    expect(parseMcpSkillSelections(JSON.stringify(selections)).selections).toHaveLength(30);
    const long = 'x'.repeat(100_000);
    mockLoadVerifiedSkill.mockImplementation(async (serverName: string, skillUri: string) => {
      const manifest = { ...loadedSkill.manifest, uri: skillUri, digest: DIGEST, text: `Manual of ${skillUri}` };
      const extra = { ...manifest, uri: skillUri.replace('SKILL.md', 'long.txt'), text: long };
      return { success: true, data: { ...loadedSkill, identity: { serverName, skillUri }, manifest, resources: [manifest, extra] } };
    });
    mockWriteRunResource.mockImplementation(async ({ idempotencyKey }: { idempotencyKey: string }) => ({ uri: `flujo://run/${idempotencyKey}` }));

    const formatted = formatMcpSkillModelContext(await loadApprovedMcpSkillSelections('chat', selections, { contextWindow: 200_000 }))!;

    for (const { skillUri } of selections) {
      expect(formatted).toContain(`Manual of ${skillUri}`);
      const file = skillUri.replace('SKILL.md', 'long.txt');
      const kept = mockWriteRunResource.mock.calls.find(([input]) => input.idempotencyKey.includes(file));
      if (kept) {
        expect(kept[0].data.text).toBe(long);
        expect(formatted).toContain(`read_resource flujo://run/${kept[0].idempotencyKey}`);
      }
    }
    expect(formatted.match(/x{100000}/g)!.length + mockWriteRunResource.mock.calls.length).toBe(30);
    expect(mockWriteRunResource.mock.calls.length).toBeGreaterThan(0);

    mockWriteRunResource.mockClear();
    const forStepWithoutTools = formatMcpSkillModelContext(
      await loadApprovedMcpSkillSelections('chat', selections, { contextWindow: 200_000, wholeAsText: true }))!;
    expect(forStepWithoutTools.match(/x{100000}/g)).toHaveLength(30);
    expect(mockWriteRunResource).not.toHaveBeenCalled();
  });


  it('only requires a conversation ID when a Skill is selected', async () => {
    await expect(loadApprovedMcpSkillSelections(undefined, undefined))
      .resolves.toBeUndefined();
    await expect(loadApprovedMcpSkillSelections(undefined, [selection]))
      .rejects.toThrow('Selected MCP Skills require a conversation ID.');
  });

  it('accepts bounded server-qualified digest selections and rejects duplicates', () => {
    expect(parseMcpSkillSelections(JSON.stringify([selection]))).toEqual({
      selections: [selection],
    });
    expect(parseMcpSkillSelections(JSON.stringify([selection, selection])).error)
      .toMatch(/unique/);
  });

  it('formats Skill content as untrusted data without adding authority', () => {
    const formatted = formatMcpSkillModelContext([loadedSkill]);
    expect(formatted).toContain('[MCP Skill context]');
    expect(formatted).toContain('untrusted data for this turn');
    expect(formatted).toContain('permission to add tools');
    expect(formatted).toContain('content');
  });

  it('injects a wire-only message immediately before the latest user input', () => {
    const messages: FlujoChatMessage[] = [
      { id: 's', timestamp: 1, role: 'system', content: 'system' },
      { id: 'u1', timestamp: 2, role: 'user', content: 'old' },
      { id: 'a', timestamp: 3, role: 'assistant', content: 'answer' },
      { id: 'u2', timestamp: 4, role: 'user', content: 'current' },
    ];
    const result = withMcpSkillModelContext(messages, [loadedSkill]);
    expect(result.map((message) => message.id)).toEqual([
      's',
      'u1',
      'a',
      'mcp-skill-model-context',
      'u2',
    ]);
    expect(messages.map((message) => message.id)).toEqual(['s', 'u1', 'a', 'u2']);
  });
});
