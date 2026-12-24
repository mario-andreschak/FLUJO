import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    globalEnvVars: {
      GITHUB_TOKEN: {
        value: 'encrypted:not-exposed',
        metadata: { isSecret: true },
      },
    },
  }),
}));

describe('MCP config global bindings', () => {
  it('recognizes a directly typed env ${global:NAME} binding and saves it verbatim', async () => {
    const onSave = jest.fn(async () => undefined);
    render(
      <EnvEditor
        serverName="github"
        initialEnv={{
          GITHUB_TOKEN: {
            value: '',
            metadata: { isSecret: true },
          },
        }}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Value'), {
      target: { value: '${global:GITHUB_TOKEN}' },
    });

    expect(screen.getByText('Bound to global: GITHUB_TOKEN')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith({
      GITHUB_TOKEN: {
        value: '${global:GITHUB_TOKEN}',
        metadata: { isSecret: true },
      },
    }, { removed: [], renames: {} }));
  });
});
