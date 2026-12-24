/** @jest-environment-options {"url": "https://flujo.example.com/settings"} */
import { render, screen } from '@testing-library/react';
import NetworkExposureSettings from '@/frontend/components/Settings/NetworkExposureSettings';

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: { speech: { enabled: true } }, updateSettings: jest.fn() }),
}));

it('shows the address for app views on a page behind https, also when FLUJO is open to this computer only', async () => {
  global.fetch = jest.fn(async (url: string) => ({
    ok: true, json: async () => url === '/api/network-exposure'
      ? { active: 'localhost', installMode: 'git', appViewPort: 4201, appViewAddressSet: false } : { active: {}, configured: {} },
  })) as never;
  render(<NetworkExposureSettings />);
  expect(await screen.findByLabelText('Address for app views')).toBeEnabled();
});
