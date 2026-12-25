/** @jest-environment ./jest.environment.jsdom.cjs */

import { cleanup, render } from '@testing-library/react';
import '@testing-library/jest-dom';

import LivingWorldGate from '@/frontend/components/AmbientWorld/LivingWorldGate';

const goTo = (address: string) => window.history.replaceState(null, '', address);
const mockTheme = {
  landscapeMode: 'start' as 'off' | 'start' | 'everywhere',
  themeHydrated: true,
};

jest.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/frontend/lazy', () => {
  const dynamicRiverWorldStub = jest.fn(({ scene }) => <div data-living-world-stub={scene.id} />);
  return {
    lazyOptional: () => dynamicRiverWorldStub,
    dynamicRiverWorldStub,
  };
});

jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => mockTheme,
}));

const { dynamicRiverWorldStub: mockDynamicRiverWorld } = jest.requireMock('@/frontend/lazy') as {
  dynamicRiverWorldStub: jest.Mock;
};

describe('Living Watershed lazy gate', () => {
  afterEach(() => {
    cleanup();
    mockDynamicRiverWorld.mockClear();
    goTo('/');
    mockTheme.landscapeMode = 'start';
    mockTheme.themeHydrated = true;
  });

  it('does not mount before the appearance preference hydrates', () => {
    mockTheme.themeHydrated = false;
    const { container } = render(<LivingWorldGate />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each(['/', '/chat'])('shows the same landscape wherever a new chat begins, at %s', (address) => {
    goTo(address);
    const start = render(<LivingWorldGate />);
    expect(start.container.querySelector('[data-living-world-stub=home]')).toBeInTheDocument();
  });

  it.each(['/settings', '/chat?conversation=a'])('shows no default landscape at %s', (address) => {
    goTo(address);
    const { container } = render(<LivingWorldGate />);
    expect(container).toBeEmptyDOMElement();
    expect(mockDynamicRiverWorld).not.toHaveBeenCalled();
  });

  it('can show around every ordinary page', () => {
    goTo('/models');
    mockTheme.landscapeMode = 'everywhere';
    const { container } = render(<LivingWorldGate />);
    expect(container.querySelector('[data-living-world-stub=models]')).toBeInTheDocument();
  });

  it('stays off on every page when switched off', () => {
    mockTheme.landscapeMode = 'off';
    const { container } = render(<LivingWorldGate />);
    expect(container).toBeEmptyDOMElement();
  });
});
