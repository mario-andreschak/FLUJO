import type { UltrateamMemberInput } from '@/shared/types/ultrateam';

/** The smallest team that can finish a job: someone who plans, someone who builds and someone who checks. */
export const SMALL_TEAM: readonly UltrateamMemberInput[] = [
  { name: 'planner', role: 'lead' },
  { name: 'builder', role: 'builder' },
  { name: 'reviewer', role: 'reviewer' },
];
