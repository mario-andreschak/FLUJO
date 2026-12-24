jest.mock('node:v8', () => ({ getHeapStatistics: jest.fn() }));
import { getHeapStatistics } from 'node:v8';
import { acquireChatIngress, getChatIngressDiagnostics } from '@/utils/http/chatIngress';
import { acquireFlowRunAdmission, getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';
import { getAllocationReservationSnapshot } from '@/backend/execution/flow/allocationReservations';
const MiB = 1024 ** 2;
function headroom(bytes: number) {
  jest.mocked(getHeapStatistics).mockReturnValue({ heap_size_limit: 1024 * MiB,
    used_heap_size: 1024 * MiB * 0.8 - 64 * MiB - bytes } as ReturnType<typeof getHeapStatistics>);
}
beforeEach(() => {
  headroom(512 * MiB);
  jest.spyOn(process, 'memoryUsage').mockReturnValue({ rss: 128 * MiB } as ReturnType<typeof process.memoryUsage>);
});
afterEach(() => {
  expect(getAllocationReservationSnapshot().total).toBe(0);
  expect(getChatIngressDiagnostics().active).toBe(0);
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
  jest.restoreAllMocks();
});
it('observes every live owner and drains only the one that settles', () => {
  const input = acquireChatIngress({ method: 'POST', url: 'http://localhost', headers: new Headers() });
  const run = acquireFlowRunAdmission({});
  try {
    expect(getAllocationReservationSnapshot()).toEqual({ ingress: 96 * MiB, run: MiB, publication: 0, total: 97 * MiB });
    run.release();
    expect(getAllocationReservationSnapshot()).toMatchObject({ run: 0, total: 96 * MiB });
    input.release();
    expect(getAllocationReservationSnapshot().total).toBe(0);
  } finally { input.release(); run.release(); }
});
it('charges input while a run checks the remaining headroom', () => {
  const input = acquireChatIngress({ method: 'POST', url: 'http://localhost', headers: new Headers() });
  try {
    headroom(96 * MiB);
    expect(() => acquireFlowRunAdmission({})).toThrow(expect.objectContaining({ code: 'FLOW_RUN_MEMORY' }));
    expect(getAllocationReservationSnapshot()).toMatchObject({ ingress: 96 * MiB, run: 0 });
  } finally { input.release(); }
});
it('charges a run while input checks the remaining headroom', () => {
  const run = acquireFlowRunAdmission({});
  try {
    headroom(96 * MiB);
    expect(() => acquireChatIngress({ method: 'POST', url: 'http://localhost', headers: new Headers() }))
      .toThrow(expect.objectContaining({ code: 'CHAT_INPUT_MEMORY' }));
  } finally { run.release(); }
});
