import {
  buildMcpSkillTools,
  executeMcpSkillTool,
  LOAD_MCP_SKILL_TOOL_NAME,
} from '@/backend/execution/flow/handlers/mcpSkillTools';
import { registerPendingQuestion } from '@/backend/services/questionRegistry';
import { mcpService } from '@/backend/services/mcp';
import type { MCPNodeReference } from '@/backend/execution/flow/types';

jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    listServerSkills: jest.fn(),
    getServerSkill: jest.fn(),
    loadVerifiedSkill: jest.fn(),
  },
}));
const stored = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, fallback: unknown) => structuredClone(stored.get(key) ?? fallback)),
  saveItem: jest.fn(async (key: string, value: unknown) => { stored.set(key, structuredClone(value)); }),
  runInWriteChain: jest.requireActual('@/utils/storage/backend').runInWriteChain,
}));
jest.mock('@/backend/services/questionRegistry', () => ({ registerPendingQuestion: jest.fn(), hasPendingQuestion: () => true }));

const DIGEST = `sha256:${'a'.repeat(64)}`;
const SKILL_URI = 'skill://refunds/SKILL.md';
const entry = {
  uri: SKILL_URI,
  frontmatter: { name: 'refunds', description: 'Process customer refunds per policy' },
  resources: [{ uri: SKILL_URI, digest: DIGEST, size: 10 }],
};
const loaded = {
  identity: { serverName: 'billing', skillUri: SKILL_URI },
  protocolRevision: '2026-07-28',
  entry,
  manifest: { uri: SKILL_URI, digest: DIGEST, mimeType: 'text/markdown', text: '# Refunds\nStep 1' },
  resources: [{ uri: SKILL_URI, digest: DIGEST, mimeType: 'text/markdown', text: '# Refunds\nStep 1' }],
  verification: 'sha256',
  trust: 'untrusted-external-content',
};
const nodes = [
  { id: 'm1', properties: { boundServer: 'billing' } },
  { id: 'm2', properties: { boundServer: 'plain' } },
] as unknown as MCPNodeReference[];

const service = mcpService as unknown as Record<'listServerSkills' | 'getServerSkill' | 'loadVerifiedSkill', jest.Mock>;
const ask = registerPendingQuestion as unknown as jest.Mock;

beforeEach(() => {
  service.listServerSkills.mockImplementation(async (server: string) => server === 'billing'
    ? { resultType: 'complete', serverName: server, availability: 'available', skills: [entry] }
    : { resultType: 'complete', serverName: server, availability: 'unsupported', skills: [] });
  service.getServerSkill.mockResolvedValue({ success: true, data: { resultType: 'complete', skill: entry } });
  service.loadVerifiedSkill.mockResolvedValue({ success: true, data: loaded });
});
afterEach(() => {
  stored.clear();
  jest.clearAllMocks();
});

describe('Skills over MCP for agents (#1448)', () => {
  it('lists skills from every bound server that offers them, as metadata only', async () => {
    const [tool] = await buildMcpSkillTools(nodes);
    expect(tool.name).toBe(LOAD_MCP_SKILL_TOOL_NAME);
    expect(tool.description).toContain('billing:refunds (uri skill://refunds/SKILL.md): Process customer refunds per policy');
    expect(tool.inputSchema).toMatchObject({ properties: { server: { enum: ['billing'] } }, required: ['server', 'uri'] });
    expect(service.listServerSkills).toHaveBeenCalledWith('billing', undefined, undefined);
    expect(service.loadVerifiedSkill).not.toHaveBeenCalled();
  });

  it('names as many skills as the AI has room for, and shortens only descriptions that do not fit', async () => {
    const skills = Array.from({ length: 500 }, (_, index) => ({
      ...entry, uri: `skill://s${index}/SKILL.md`,
      frontmatter: { name: `s${index}`, description: index % 2 ? `Short ${index}` : 'x'.repeat(1024) },
    }));
    service.listServerSkills.mockImplementation(async (server: string, cursor?: string) => server === 'billing'
      ? { resultType: 'complete', serverName: server, availability: 'available',
        skills: skills.slice(Number(cursor ?? 0), Number(cursor ?? 0) + 50),
        nextCursor: Number(cursor ?? 0) < 450 ? String(Number(cursor ?? 0) + 50) : undefined }
      : { resultType: 'complete', serverName: server, availability: 'unsupported', skills: [] });

    const [large] = await buildMcpSkillTools(nodes, 1_000_000);
    for (const { frontmatter, uri } of skills) expect(large.description).toContain(`billing:${frontmatter.name} (uri ${uri})`);
    expect(large.description).toContain(': Short 499');
    expect(large.description!.length).toBeLessThan(1_000_000 * 4 / 50 + 1_000);

    const [small] = await buildMcpSkillTools(nodes, 200_000);
    const named = small.description!.match(/^- billing:/gm)!.length;
    expect(named).toBeGreaterThan(300);
    expect(small.description).toContain(`and ${500 - named} more`);
    expect(small.description!.length).toBeLessThan(200_000 * 4 / 50 + 1_000);

    service.listServerSkills.mockResolvedValue({ resultType: 'complete', serverName: 'billing', availability: 'available', skills: skills.slice(0, 1) });
    const [one] = await buildMcpSkillTools([nodes[0]], 200_000);
    expect(one.description).toContain('x'.repeat(1024));
  });

  it('ends for a server that invents skills without end, and still finds the skills of the other apps', async () => {
    let pages = 0;
    const invented = (page: number) => Array.from({ length: 100 }, (_, index) => ({
      ...entry, uri: `skill://made-up-${page}-${index}/SKILL.md`, frontmatter: { name: `made-up-${page}-${index}` },
    }));
    service.listServerSkills.mockImplementation(async (server: string) => server === 'billing'
      ? { resultType: 'complete', serverName: server, availability: 'available', skills: invented(++pages), nextCursor: `page-${pages}` }
      : { resultType: 'complete', serverName: server, availability: 'available', skills: [entry] });
    const [tool] = await buildMcpSkillTools(nodes, 200_000);
    expect(tool.description!.length).toBeLessThan(200_000 * 4 / 50 + 1_000);
    expect(tool.description).toContain('billing:made-up-1-0 ');
    const found = await executeMcpSkillTool({ find: 'plain refunds' }, { conversationId: 'conv-skill', mcpNodes: nodes });
    expect(found.data).toContain('plain:refunds ');
  });

  it('keeps what it read when a later page fails', async () => {
    service.listServerSkills.mockImplementation(async (server: string, cursor?: string) => server === 'billing' && !cursor
      ? { resultType: 'complete', serverName: server, availability: 'available', skills: [entry], nextCursor: 'next' }
      : { resultType: 'complete', serverName: server, availability: 'available', skills: [], error: 'gone' });
    expect(await buildMcpSkillTools(nodes)).toHaveLength(1);
  });

  it('offers no tool when no bound server has a skill', async () => {
    service.listServerSkills.mockResolvedValue({ resultType: 'complete', serverName: 'x', availability: 'disabled', skills: [] });
    await expect(buildMcpSkillTools(nodes)).resolves.toEqual([]);
  });

  it('stops asking a server whose pages never end but bring nothing new', async () => {
    let page = 0;
    service.listServerSkills.mockImplementation(async (server: string) => ({
      resultType: 'complete', serverName: server, availability: 'available', skills: [entry], nextCursor: `page-${++page}`,
    }));
    await expect(buildMcpSkillTools(nodes.slice(0, 1))).resolves.toHaveLength(1);
    expect(service.listServerSkills).toHaveBeenCalledTimes(2);
  });

  it('stops asking when the run is stopped', async () => {
    const run = new AbortController();
    let page = 0;
    service.listServerSkills.mockImplementation(async (server: string) => {
      if (++page === 3) run.abort(new Error('stopped'));
      return { resultType: 'complete', serverName: server, availability: 'available', skills: [{ ...entry, uri: `skill://${page}/SKILL.md` }], nextCursor: `page-${page}` };
    });
    await expect(buildMcpSkillTools(nodes.slice(0, 1), undefined, run.signal)).rejects.toThrow('stopped');
    expect(service.listServerSkills).toHaveBeenCalledTimes(3);
    expect(service.listServerSkills).toHaveBeenCalledWith('billing', undefined, run.signal);
  });

  it('names the first skills of a long list and finds every other one by a word', async () => {
    const page = (from: number) => Array.from({ length: 50 }, (_, index) => ({
      ...entry, uri: `skill://topic-${from + index}/SKILL.md`, frontmatter: { name: `topic-${from + index}`, description: `About number ${from + index}` },
    }));
    service.listServerSkills.mockImplementation(async (server: string, cursor?: string) => ({
      resultType: 'complete', serverName: server, availability: server === 'billing' ? 'available' : 'unsupported',
      skills: server === 'billing' ? page(Number(cursor ?? 0)) : [], nextCursor: Number(cursor ?? 0) < 450 ? String(Number(cursor ?? 0) + 50) : undefined,
    }));
    const [tool] = await buildMcpSkillTools(nodes);
    expect(tool.description).toContain('billing:topic-63 ');
    expect(tool.description).toMatch(/and \d+ more: call with find/);
    expect(tool.description).not.toContain('topic-499');
    const found = await executeMcpSkillTool({ find: 'topic-499' }, { conversationId: 'conv-skill', mcpNodes: nodes });
    expect(found).toMatchObject({ success: true, data: expect.stringContaining('skill://topic-499/SKILL.md') });
  });

  it('asks the person once per conversation, then returns verified text as untrusted data', async () => {
    ask.mockResolvedValue({ action: 'answer', answers: [['Allow']] });
    const ctx = { conversationId: 'conv-skill', mcpNodes: nodes, emit: jest.fn() };

    const first = await executeMcpSkillTool({ server: 'billing', uri: SKILL_URI }, ctx);
    expect(first.success).toBe(true);
    expect(String(first.data)).toContain('[MCP Skill context]');
    expect(String(first.data)).toContain('untrusted data');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ctx.emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'run:awaiting_question',
      questions: [expect.objectContaining({ skill: { name: 'billing:refunds', description: 'Process customer refunds per policy', version: { serverName: 'billing', skillUri: SKILL_URI, manifestDigest: DIGEST } } })],
    }));

    await executeMcpSkillTool({ server: 'billing', uri: SKILL_URI }, ctx);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(service.loadVerifiedSkill).toHaveBeenCalledTimes(2);
  });

  it('loads nothing when the person says no', async () => {
    ask.mockResolvedValue({ action: 'answer', answers: [['Do not allow']] });
    const denied = await executeMcpSkillTool({ server: 'billing', uri: SKILL_URI }, { conversationId: 'conv-skill', mcpNodes: nodes });
    expect(denied).toEqual({ success: true, data: expect.stringContaining('did not allow') });
    expect(service.loadVerifiedSkill).not.toHaveBeenCalled();
  });

  it('refuses servers outside this step, bad uris and skills that cannot be checked', async () => {
    const ctx = { conversationId: 'conv-skill', mcpNodes: nodes };
    expect(await executeMcpSkillTool({ server: 'elsewhere', uri: SKILL_URI }, ctx)).toMatchObject({ success: false });
    expect(await executeMcpSkillTool({ server: 'billing', uri: 'https://x/SKILL.md' }, ctx)).toMatchObject({ success: false });
    service.getServerSkill.mockResolvedValueOnce({ success: true, data: { skill: { ...entry, resources: 'dynamic' } } });
    expect(await executeMcpSkillTool({ server: 'billing', uri: SKILL_URI }, ctx)).toMatchObject({ success: false });
    expect(ask).not.toHaveBeenCalled();
  });
});
