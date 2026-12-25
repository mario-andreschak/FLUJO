import {
  buildStatisticsRankingUrl,
  buildStatisticsUrl,
  todayIn,
} from '@/frontend/services/statistics';

describe('statistics frontend service', () => {
  it('knows which day it is for the person', () => {
    const lateInTheEvening = new Date('2026-07-30T23:30:00Z');
    expect(todayIn('UTC', lateInTheEvening)).toBe('2026-07-30');
    expect(todayIn('Europe/Berlin', lateInTheEvening)).toBe('2026-07-31');
  });

  it('asks for days in the time zone of the browser and for the rows after a cursor', () => {
    const query = new URL(buildStatisticsRankingUrl(
      { range: { from: '2026-07-24', to: '2026-07-30' }, sort: { field: 'cost', direction: 'desc' } },
      { dimension: 'tools', cursor: 'next' },
    ), 'http://localhost').searchParams;
    expect(Object.fromEntries(query)).toEqual({
      from: '2026-07-24', to: '2026-07-30', timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      sort: 'cost', direction: 'desc', view: 'ranking', dimension: 'tools', cursor: 'next',
    });
  });

  it('serializes every aggregate filter with the API contract keys', () => {
    const url = buildStatisticsUrl({
      range: { from: '2026-07-24', to: '2026-07-30' },
      personaIds: ['persona-a'],
      activityIds: ['activity-a'],
      behaviorRevisionIds: ['behavior-revision-a'],
      flowIds: ['flow-a', 'flow-b'],
      plannedExecutionIds: ['plan-a'],
      sources: ['chat', 'schedule'],
      statuses: ['completed', 'skipped'],
      modelIds: ['model-a'],
      providerIds: ['provider-a'],
      credentialIds: ['cred_opaque'],
    }, ['models', 'apps']);
    const parsed = new URL(url, 'http://localhost');

    expect(parsed.pathname).toBe('/api/statistics');
    expect(parsed.searchParams.get('from')).toBe('2026-07-24');
    expect(parsed.searchParams.get('to')).toBe('2026-07-30');
    expect(parsed.searchParams.getAll('personaId')).toEqual(['persona-a']);
    expect(parsed.searchParams.getAll('activityId')).toEqual(['activity-a']);
    expect(parsed.searchParams.getAll('behaviorRevisionId')).toEqual(['behavior-revision-a']);
    expect(parsed.searchParams.getAll('flowId')).toEqual(['flow-a', 'flow-b']);
    expect(parsed.searchParams.getAll('plannedExecutionId')).toEqual(['plan-a']);
    expect(parsed.searchParams.getAll('source')).toEqual(['chat', 'schedule']);
    expect(parsed.searchParams.getAll('status')).toEqual(['completed', 'skipped']);
    expect(parsed.searchParams.getAll('modelId')).toEqual(['model-a']);
    expect(parsed.searchParams.getAll('providerId')).toEqual(['provider-a']);
    expect(parsed.searchParams.getAll('credentialId')).toEqual(['cred_opaque']);
    expect(parsed.searchParams.getAll('rankings')).toEqual(['models', 'apps']);
  });

  it('says so when it needs no rankings, because without a word every one is counted', () => {
    const url = buildStatisticsUrl({ range: { from: '2026-07-24', to: '2026-07-30' } }, []);
    expect(new URL(url, 'http://localhost').searchParams.getAll('rankings')).toEqual(['']);
  });
});
