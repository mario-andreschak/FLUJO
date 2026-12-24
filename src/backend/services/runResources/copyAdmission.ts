/** Process-wide admission must also be shared by independently loaded route bundles. */
const MAX_ACTIVE = 4;
interface CopyAdmissionState {
  active: number;
  queued: Array<() => void>;
}
declare global {
  var __flujo_run_resource_copy_admission: CopyAdmissionState | undefined;
}
const state = global.__flujo_run_resource_copy_admission
  ?? (global.__flujo_run_resource_copy_admission = { active: 0, queued: [] });

export function getRunResourceCopyPressure() {
  return { active: state.active, queued: state.queued.length, maxActive: MAX_ACTIVE };
}

/** At most `MAX_ACTIVE` copies run at once and all others wait their turn. Reserve before opening files/loading indexes; queued requests retain no payload. */
export async function withRunResourceCopyAdmission<T>(task: () => Promise<T>): Promise<T> {
  if (state.active < MAX_ACTIVE) {
    state.active++;
  } else {
    await new Promise<void>(resolve => state.queued.push(resolve));
    // The predecessor transfers its active reservation directly to this waiter.
    // A new caller cannot take the slot between release and the resumed waiter.
  }
  try {
    return await task();
  } finally {
    const next = state.queued.shift();
    if (next) next();
    else state.active--;
  }
}
