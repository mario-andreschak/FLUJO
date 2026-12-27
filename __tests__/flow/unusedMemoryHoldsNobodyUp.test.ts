import { getHeapStatistics } from 'node:v8';
import vm from 'node:vm';
import { NextRequest } from 'next/server';
import { acquireFlowRunAdmissionWhenAvailable } from '@/backend/execution/flow/runAdmission';
import { acquireChatIngressWhenAvailable } from '@/utils/http/chatIngress';

jest.mock('node:v8', () => ({ ...jest.requireActual('node:v8'), getHeapStatistics: jest.fn() }));

const MiB = 1024 * 1024;
const heapHolds = (used: number) => jest.mocked(getHeapStatistics)
  .mockReturnValue({ used_heap_size: used * MiB, heap_size_limit: 4096 * MiB } as ReturnType<typeof getHeapStatistics>);

afterEach(() => { jest.restoreAllMocks(); });

it.each([
  ['message', () => acquireFlowRunAdmissionWhenAvailable({ conversationId: 'chat', prompt: 'Hello' }, {})],
  ['request', () => acquireChatIngressWhenAvailable(new NextRequest('http://localhost/v1/chat/completions', { method: 'POST', body: '{}' }))],
] as const)('a %s that finds the memory full has it cleared of what nothing needs any more, and goes on', async (_what, enter) => {
  heapHolds(3_900);
  const clearing = jest.spyOn(vm, 'measureMemory').mockImplementation(async () => {
    heapHolds(300);
    return {} as Awaited<ReturnType<typeof vm.measureMemory>>;
  });
  (await enter()).release();
  expect(clearing).toHaveBeenCalledTimes(1);
});
