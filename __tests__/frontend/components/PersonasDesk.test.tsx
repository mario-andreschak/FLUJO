import { act, render, screen } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';

const listDrafts = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/frontend/services/personas', () => ({ personasService: { listDrafts: () => listDrafts() } }));
jest.mock('@/frontend/components/Personas/PersonasGallery', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Personas/PersonaCreationWizard', () => ({ __esModule: true, default: () => null }));

import PersonasDesk from '@/frontend/components/Personas';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';

const draft = { id: 'draft_1', revision: 1, updatedAt: '2030-01-01T00:00:00.000Z', payload: { name: 'Half a gardener' } };

let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  stream = installChangeStream();
});
afterEach(() => { jest.useRealTimers(); });
const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it('shows the unfinished agents at once after the password, without the old error', async () => {
  listDrafts.mockRejectedValue(new Error('FLUJO is locked'));
  render(<PersonasDesk />);
  await passTime(10 * 60_000);
  expect(screen.getByText('FLUJO is locked')).toBeInTheDocument();

  listDrafts.mockResolvedValue([draft]);
  window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
  await passTime(100);
  expect(screen.getByText('Half a gardener')).toBeInTheDocument();
  expect(screen.queryByText('FLUJO is locked')).toBeNull();
});

it('shows an unfinished agent another window saved', async () => {
  listDrafts.mockResolvedValue([]);
  render(<PersonasDesk />);
  await passTime(6_000);
  listDrafts.mockResolvedValue([draft]);
  stream.changed('personas');
  await passTime(100);
  expect(screen.getByText('Half a gardener')).toBeInTheDocument();
});
