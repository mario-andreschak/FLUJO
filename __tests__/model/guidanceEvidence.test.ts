import { GUIDANCE_EVIDENCE, type GuidanceEvidenceRow } from '@/shared/types/model/guidanceEvidence';

/**
 * Light guidance is granted only by recorded evidence (#1701). Every row names
 * the measuring round behind it and meets the decision rule, so a row cannot
 * be added on a hunch.
 */
function problems(row: GuidanceEvidenceRow): string[] {
  const { run } = row;
  const found: string[] = [];
  if (!/^[a-z]+(?:-[a-z]+)+$/.test(row.family)) found.push('family is not a lower-case family name such as claude-opus');
  if (!row.version.every((part) => Number.isInteger(part) && part >= 0)) found.push('version is not whole numbers');
  if (row.covers.some((family) => family === row.family || !/^[a-z]+(?:-[a-z]+)+$/.test(family)) || new Set(row.covers).size !== row.covers.length) {
    found.push('covers must name other families, once each');
  }
  if (row.covers.some((family) => family.split('-')[0] !== row.family.split('-')[0])) found.push('covers must stay with the same maker');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(run.date) || Number.isNaN(Date.parse(run.date))) found.push('date is not YYYY-MM-DD');
  if (!/^[0-9a-f]{7,40}$/.test(run.commit)) found.push('commit is not a git hash');
  for (const rate of [run.lightPassRate, run.fullPassRate]) {
    if (!(rate >= 0 && rate <= 1)) found.push('a pass rate is outside 0 to 1');
  }
  if (run.lightMinusFull[0] > run.lightMinusFull[1] || run.wobble[0] > run.wobble[1]) found.push('a range is upside down');
  if (run.lightMinusFull[0] < run.wobble[0]) found.push('Light minus Full falls below the wobble of Full against itself');
  const [passed, rounds] = run.crashRounds;
  if (rounds < 20 || passed !== rounds) found.push('not every crash and cancel round passed at Light (at least 20)');
  const { light, full } = run.costPerPassedCase;
  if (light !== null && full !== null && light > full) found.push('cost per passed case rose with Light');
  return found;
}

describe('guidance evidence rows (#1701)', () => {
  it('each row cites its measuring round and meets the decision rule', () => {
    expect(GUIDANCE_EVIDENCE.map((row) => [`${row.family} ${row.routeGroup}`, problems(row)]))
      .toEqual(GUIDANCE_EVIDENCE.map((row) => [`${row.family} ${row.routeGroup}`, []]));
  });

  it('has one row per family, version and route group', () => {
    const keys = GUIDANCE_EVIDENCE.map((row) => `${row.family}@${row.version.join('.')}/${row.routeGroup}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('rejects a row that does not meet the rule', () => {
    const row: GuidanceEvidenceRow = {
      family: 'claude-opus', version: [5, 5], routeGroup: 'direct', lowestEffort: 'medium', measuredWithoutEffort: true, covers: ['claude-opus', 'gpt-sol'],
      run: {
        date: '2026-12-12', commit: 'abc1234', lightPassRate: 0.9, fullPassRate: 0.95,
        lightMinusFull: [-0.09, -0.01], wobble: [-0.03, 0.03], crashRounds: [19, 20], costPerPassedCase: { light: 0.02, full: 0.01 },
      },
    };
    expect(problems(row)).toEqual([
      'covers must name other families, once each',
      'covers must stay with the same maker',
      'Light minus Full falls below the wobble of Full against itself',
      'not every crash and cancel round passed at Light (at least 20)',
      'cost per passed case rose with Light',
    ]);
  });
});
