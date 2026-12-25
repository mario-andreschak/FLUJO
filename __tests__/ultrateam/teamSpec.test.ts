import { checkUltrateamMember, checkUltrateamProposal, factoryAgentsFor } from '@/backend/services/ultrateam/teamSpec';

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

  it('takes a goal and instructions of any length', () => {
    const goal = 'Describe every part. '.repeat(5_000).trim();
    const instructions = 'Check each number. '.repeat(5_000).trim();
    const checked = checkUltrateamProposal({ ...team, goal, members: [...team.members.slice(0, 3), { name: 'critic', role: 'critic', instructions }] });
    expect(checked).toMatchObject({ ok: true, team: { goal } });
    expect(checked.ok && checked.team.members[3].instructions).toBe(instructions);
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
  it('takes an effort and a linked machine per member, and names a wrong one (#1889)', () => {
    const checked = checkUltrateamProposal({ ...team, members: [
      { name: 'boss', role: 'lead', model: 'gpt-x', effort: 'HIGH' },
      { name: 'far', role: 'builder', machineId: 'laptop-2', model: 'qwen' },
      ...team.members.slice(2),
    ] });
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(checked.team.members[0]).toMatchObject({ name: 'boss', model: 'gpt-x', effort: 'high' });
      expect(checked.team.members[1]).toMatchObject({ name: 'far', machineId: 'laptop-2' });
    }
    const wrong = (member: Record<string, unknown>) => checkUltrateamMember(member, { taken: new Set(['boss']) });
    expect(wrong({ name: 'x', role: 'builder', effort: 'enormous' })).toEqual({ ok: false, error: expect.stringMatching(/^x: effort is one of minimal, low, medium, high, xhigh, max, ultra\.$/) });
    expect(wrong({ name: 'x', role: 'builder', machineId: 'no spaces allowed' })).toEqual({ ok: false, error: expect.stringMatching(/machineId is the id of a connected machine/) });
    expect(wrong({ name: 'x', role: 'builder', machineId: 'laptop-2', apps: ['filesystem'] })).toEqual({ ok: false, error: expect.stringMatching(/apps are this computer's own/) });
    expect(wrong({ name: 'Boss', role: 'builder' })).toEqual({ ok: false, error: 'Boss: two members have this name.' });
  });
});
