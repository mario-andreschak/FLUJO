/** @jest-environment jsdom */
/** An agent asks to send keys to another machine (#1917): the person sees the machine and every key, then says yes or no. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SendKeysCard from '@/frontend/components/Chat/SendKeysCard';

it('names the machine and every key, and passes the answer on', () => {
  const onApprove = jest.fn();
  const onReject = jest.fn();
  const keys = [{ of: 'My GPT', key: 'API key' }, { of: 'github', key: 'Environment variable GITHUB_TOKEN' }];
  render(<SendKeysCard toolCallId="call-1" argumentsJson={JSON.stringify({ machine: 'Studio PC', keys })} onApprove={onApprove} onReject={onReject} />);
  expect(screen.getByRole('region', { name: 'Send keys to Studio PC?' })).toBeInTheDocument();
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['My GPT: API key', 'github: Setting GITHUB_TOKEN']);
  fireEvent.click(screen.getByRole('button', { name: 'No' }));
  expect(onReject).toHaveBeenCalledWith('call-1');
  fireEvent.click(screen.getByRole('button', { name: 'Send the keys' }));
  expect(onApprove).toHaveBeenCalledWith('call-1');
});
