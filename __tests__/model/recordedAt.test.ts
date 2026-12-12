import { createRecordedAt } from '@/backend/services/model/adapters/recordedAt';

it('gives each message the time it was recorded, one millisecond apart when the clock stands still (#1758)', () => {
  const readings = [1_000, 1_000, 1_000, 181_000, 180_500];
  const next = createRecordedAt(() => readings.shift()!);
  expect([next(), next(), next(), next(), next()]).toEqual([1_000, 1_001, 1_002, 181_000, 181_001]);
});
