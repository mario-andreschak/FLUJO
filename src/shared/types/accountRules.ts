import { TEAM_ROLES, USER_NAME_PATTERN } from '../../../scripts/account-rules.mjs';

export * from '../../../scripts/account-rules.mjs';

export type TeamRole = typeof TEAM_ROLES[number];

/** The name a person signs in with, made from what somebody typed: "Ana Maria" signs in as "ana-maria". */
export function signInNameFrom(typed: string): string {
  const name = typed.trim().toLowerCase();
  if (USER_NAME_PATTERN.test(name)) return name;
  return name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64).replace(/-+$/, '');
}

/** The code of a refusal: only people who may use the computer FLUJO runs on may do this. */
export const HOST_ACCESS_REQUIRED = 'HOST_ACCESS_REQUIRED';
