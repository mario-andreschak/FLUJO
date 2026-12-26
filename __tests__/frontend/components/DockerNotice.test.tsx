import { fireEvent, render, screen } from '@testing-library/react';
import DockerNotice from '@/frontend/components/DockerNotice';

beforeEach(() => window.localStorage.clear());

it('gives the lines that belong together, for the port this page was opened at, and the way to sign in', () => {
  render(<DockerNotice isComputerUnknown />);
  const notice = screen.getByTestId('docker-computer-unknown');
  const port = window.location.port || '4200';
  expect(notice).toHaveTextContent('cannot see that you are at this computer');
  fireEvent.click(screen.getByRole('button', { name: 'Show the lines' }));
  expect(notice).toHaveTextContent(`"127.0.0.1:${port}:4200"`);
  expect(notice).toHaveTextContent(`FLUJO_PORT_ON_THIS_COMPUTER: "127.0.0.1:${port}"`);
  expect(screen.getByRole('link', { name: 'Turn on sign-in' })).toHaveAttribute('href', '/settings?section=users');
});

it('says once what the next update takes away, and again only when it is something else', () => {
  const { unmount } = render(<DockerNotice lostWithContainer="installation" />);
  expect(screen.getByTestId('docker-lost')).toHaveTextContent('the connections to your other machines');
  expect(screen.getByRole('link', { name: 'How to keep them' })).toHaveAttribute('href', expect.stringContaining('docker.md#keep-what-is-in-an-older-container'));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByTestId('docker-lost')).toBeNull();
  unmount();
  const second = render(<DockerNotice lostWithContainer="installation" />);
  expect(screen.queryByTestId('docker-lost')).toBeNull();
  second.unmount();
  render(<DockerNotice lostWithContainer="everything" />);
  expect(screen.getByTestId('docker-lost')).toHaveTextContent('all chats, agents, apps and settings');
});

it('says nothing where nothing is missing', () => {
  const { container } = render(<DockerNotice isComputerUnknown={false} />);
  expect(container).toBeEmptyDOMElement();
});
