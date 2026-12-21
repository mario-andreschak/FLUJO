/** Marks a request as one of FLUJO's own pages (see assertOwnerWriteRequest). */
export const OWNER_ACTION_HEADERS = { 'Content-Type': 'application/json', 'X-Flujo-Owner-Action': '1' } as const;
