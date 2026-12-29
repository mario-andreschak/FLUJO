import * as routeAdmission from '@/backend/execution/flow/runAdmission';

it('frees a waiting run registered by the route copy when the startup copy needs a run slot', async () => {
  const previousMax = process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';

  const parked = routeAdmission.acquireFlowRunAdmission({ conversationId: 'waiting-route-chat' });
  let isParked = true;
  routeAdmission.onRunSlotsFull(({ reason }) => {
    if (!isParked || reason !== 'slots') return false;
    isParked = false;
    void Promise.resolve().then(() => parked.release());
    return true;
  });

  let startupAdmission!: typeof routeAdmission;
  jest.isolateModules(() => {
    startupAdmission = jest.requireActual('@/backend/execution/flow/runAdmission');
  });

  let scheduledPermit: routeAdmission.FlowRunAdmissionPermit | undefined;
  try {
    scheduledPermit = await startupAdmission.acquireFlowRunAdmissionWhenAvailable(
      { conversationId: 'startup-scheduled-run' },
      { deadline: Date.now() + 1_000 },
    );
    expect(isParked).toBe(false);
  } finally {
    isParked = false;
    parked.release();
    scheduledPermit?.release();
    if (previousMax === undefined) delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
    else process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = previousMax;
  }
});
