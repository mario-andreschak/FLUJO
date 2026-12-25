/** @jest-environment ./jest.environment.jsdom.cjs */

import { render } from '@testing-library/react';
import '@testing-library/jest-dom';

import RiverWorld from '@/frontend/components/AmbientWorld/RiverWorld';
import { RIVER_SCENES } from '@/frontend/components/AmbientWorld/sceneMap';

jest.mock('@/frontend/contexts/ThemeContext', () => ({
  useTheme: () => ({ isDarkMode: false }),
}));

describe('landscape', () => {
  it('marks the page while it is shown and leaves nothing behind', () => {
    const { container, unmount } = render(<RiverWorld scene={RIVER_SCENES.models} />);

    expect(container.querySelector('[data-living-world]')).toHaveAttribute('aria-hidden', 'true');
    expect(container).toHaveTextContent('');
    expect(document.documentElement).toHaveClass('living-world-active');
    expect(document.documentElement).toHaveAttribute('data-living-scene', 'models');

    unmount();
    expect(document.documentElement).not.toHaveClass('living-world-active');
    expect(document.documentElement).not.toHaveAttribute('data-living-scene');
  });
});
