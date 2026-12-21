/** Owner: #1883 (fleet core). This FLUJO's own loopback origin, e.g. `http://127.0.0.1:4200`, for calls to itself. */
export function localOrigin(): string {
  return `http://127.0.0.1:${process.env.PORT ?? '4200'}`;
}
