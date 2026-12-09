/**
 * Long forms keep rare fields one click away under "Show advanced options",
 * and remember whether the person left that section open (#1567).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import AdvancedSection from '@/frontend/components/shared/AdvancedSection';

function renderSection(props: { forceOpen?: boolean } = {}) {
  return render(
    <AdvancedSection id="test-form" {...props}>
      <label>
        Context window
        <input />
      </label>
    </AdvancedSection>,
  );
}

describe('AdvancedSection', () => {
  beforeEach(() => window.localStorage.clear());

  it('starts folded and opens with one click', () => {
    renderSection();
    const toggle = screen.getByRole('button', { name: 'Show advanced options' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', { name: 'Context window' })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide advanced options' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Context window' })).toBeVisible();
  });

  it('remembers that the person left it open', () => {
    const { unmount } = renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Show advanced options' }));
    unmount();

    renderSection();
    expect(screen.getByRole('button', { name: 'Hide advanced options' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Context window' })).toBeVisible();
  });

  it('opens while a field inside needs attention', () => {
    renderSection({ forceOpen: true });
    expect(screen.getByRole('textbox', { name: 'Context window' })).toBeVisible();
  });
});
