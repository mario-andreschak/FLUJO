const stored = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string, fallback: unknown) => structuredClone(stored.get(key) ?? fallback)),
  saveItem: jest.fn(async (key: string, value: unknown) => { stored.set(key, structuredClone(value)); }),
  runInWriteChain: jest.requireActual('@/utils/storage/backend').runInWriteChain,
}));
import {
  approveMcpSkill,
  getApprovedMcpSkill,
} from '@/backend/services/mcp/skillApprovalRegistry';
import type { McpSkillDigest } from '@/shared/types/mcp';

const DIGEST_A = `sha256:${'a'.repeat(64)}` as McpSkillDigest;
const DIGEST_B = `sha256:${'b'.repeat(64)}` as McpSkillDigest;
const base = {
  conversationId: 'conversation-skill-approval',
  serverName: 'skills-server',
  skillUri: 'skill://pdf-skill/SKILL.md',
  manifestDigest: DIGEST_A,
};

beforeEach(() => stored.clear());

describe('MCP Skill approval registry', () => {
  it('counts for one conversation, server, normalized URI and digest, also after a restart', async () => {
    const approval = await approveMcpSkill(base, 100);
    expect(approval.skillUri).toBe('skill://pdf-skill/SKILL.md');

    jest.resetModules();
    const afterRestart = jest.requireActual('@/backend/services/mcp/skillApprovalRegistry') as typeof import('@/backend/services/mcp/skillApprovalRegistry');
    expect(await afterRestart.getApprovedMcpSkill(base, 101)).toMatchObject({ manifestDigest: DIGEST_A });
    expect(await getApprovedMcpSkill({ ...base, conversationId: 'other-conversation' }, 101)).toBeUndefined();
    expect(await getApprovedMcpSkill({ ...base, serverName: 'other-server' }, 101)).toBeUndefined();
  });

  it('ends with its time or when the skill changed, and leaves nothing behind', async () => {
    const approval = await approveMcpSkill(base, 100);
    expect(await getApprovedMcpSkill({ ...base, manifestDigest: DIGEST_B }, 101)).toBeUndefined();
    expect(await getApprovedMcpSkill(base, approval.expiresAt + 1)).toBeUndefined();

    await approveMcpSkill({ ...base, conversationId: 'other-conversation' }, approval.expiresAt + 1);
    expect(stored.get('mcp_skill_approvals')).toEqual([expect.objectContaining({ conversationId: 'other-conversation' })]);
  });
});
