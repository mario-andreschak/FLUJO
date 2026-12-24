/**
 * Provider SDKs require a positive timeout and use one JavaScript timer for it.
 * This is the largest delay Node can represent. ModelHandler treats a timeout
 * as a temporary provider interruption and keeps trying until Stop.
 */
export const LLM_REQUEST_TIMEOUT_MS = 2 ** 31 - 1;

/** Zero disables Undici's separate header and body inactivity timers. */
export const LLM_TRANSPORT_TIMEOUT_MS = 0;
