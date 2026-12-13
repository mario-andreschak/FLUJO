import { checkUltrateamProposal, factoryAgentsFor } from '@/backend/services/ultrateam/teamSpec';

const team = {
  goal: 'Write a short guide for new bakers',
  members: [
    { name: 'boss', role: 'lead' },
    { name: 'writer', role: 'developer', model: 'Fast AI', apps: ['filesystem'] },
    { name: 'editor', role: 'builder', instructions: 'Keep sentences short.' },
    { name: 'critic', role: 'critic' },
  ],
};

describe('Ultrateam proposals (#1706)', () => {
  it('reads everyday role words and keeps each member\'s AI, apps and instructions', () => {
    const checked = checkUltrateamProposal(team);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.team.members.map((member) => [member.name, member.role])).toEqual([['boss', 'lead'], ['writer', 'builder'], ['editor', 'builder'], ['critic', 'reviewer']]);
    expect(checked.team.members[1]).toMatchObject({ model: 'Fast AI', apps: [{ server: 'filesystem' }] });
    expect(factoryAgentsFor(checked.team)).toEqual([
      { id: 'boss', role: 'coordinator', purpose: team.goal },
      { id: 'writer', role: 'developer', parentId: 'boss', purpose: team.goal },
      { id: 'editor', role: 'developer', parentId: 'boss', purpose: 'Keep sentences short.' },
      { id: 'critic', role: 'verifier', parentId: 'boss', purpose: team.goal },
    ]);
  });

  it('names every problem at once', () => {
    const checked = checkUltrateamProposal({ goal: '', members: [{ name: 'a b', role: 'lead' }, { name: 'root', role: 'builder' }, { name: 'x', role: 'singer' }, { name: 'r1', role: 'reviewer' }, { name: 'R1', role: 'reviewer' }] });
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.errors).toEqual(expect.arrayContaining([
      'goal: say what the team should achieve.',
      expect.stringContaining('a b: a name is one word'),
      'root: this name is taken by the board; choose another.',
      'x: role is lead, builder or reviewer.',
      'R1: two members have this name.',
      'The team needs exactly one lead (it has 0).',
      'The team needs at least one builder.',
    ]));
  });

  it('refuses outside workers unless the person allowed them, and never for the lead', () => {
    const outside = { ...team, members: [...team.members.slice(0, 3), { name: 'critic', role: 'reviewer', outside: { program: 'codex', folder: 'C:/work' } }] };
    const off = checkUltrateamProposal(outside);
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.errors[0]).toMatch(/outside workers .* are switched off/);
    const on = checkUltrateamProposal(outside, { outsideAllowed: true });
    expect(on.ok && on.team.members[3].outside).toEqual({ program: 'codex', folder: 'C:/work' });
    const lead = checkUltrateamProposal({ ...team, members: [{ name: 'boss', role: 'lead', outside: { program: 'claude', folder: 'C:/w' } }, ...team.members.slice(1)] }, { outsideAllowed: true });
    expect(lead.ok).toBe(false);
  });

  it('refuses outside workers on a hosted FLUJO even when the setting allows them, and says why', () => {
    const outside = { ...team, members: [...team.members.slice(0, 3), { name: 'critic', role: 'reviewer', outside: { program: 'claude', folder: '/work' } }] };
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    try {
      const checked = checkUltrateamProposal(outside, { outsideAllowed: true });
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.errors).toEqual([expect.stringMatching(/^critic: Outside workers .* are not available on this hosted FLUJO\..* Make critic a FLUJO member\.$/)]);
      expect(checkUltrateamProposal(team).ok).toBe(true);
    } finally { delete process.env.FLUJO_HOSTED_CUSTOMER; }
  });
});
