import { render, screen } from '@testing-library/react';
import { AppErrorFallback } from '@/frontend/components/AppWrapper';

describe('the full-screen error page', () => {
  it('says the workspace reconnects by itself when it heals a failed file load', () => {
    render(<AppErrorFallback healing />);
    expect(screen.getByText('The workspace hit a snag')).toBeInTheDocument();
    expect(screen.getByText(/goes on by itself in a moment/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload workspace' })).toBeInTheDocument();
  });

  it('is announced as an alert, so screen readers and test drivers do not take it for the loading screen (#1578)', () => {
    render(<AppErrorFallback healing={false} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The workspace hit a snag');
  });

  it('asks for a reload when nothing heals by itself', () => {
    render(<AppErrorFallback healing={false} />);
    expect(screen.getByText(/Reload the page to go on/)).toBeInTheDocument();
    expect(screen.queryByText(/by itself/)).not.toBeInTheDocument();
  });
});
