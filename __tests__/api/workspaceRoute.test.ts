import {
  WORKSPACE_HEADER,
  WorkspaceRequestError,
  parseWorkspaceParam,
  withWorkspaceRoute,
} from '@/app/api/_workspace';
import { RefusedError } from '@/shared/refusal';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';

describe('a refusal a route does not catch itself', () => {
  it('reaches whoever asked with its words, its code and its status', async () => {
    const route = withWorkspaceRoute(async (_request: Request) => {
      throw new RefusedError('The shared value waits for a yes.', 403, 'SHARED_VALUE_WAITS');
    });
    const response = await route(new Request('http://localhost/api/model/key', { method: 'POST' }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'The shared value waits for a yes.', code: 'SHARED_VALUE_WAITS' });
  });

  it('does not hide any other error', async () => {
    const route = withWorkspaceRoute(async (_request: Request) => { throw new Error('broken'); });
    await expect(route(new Request('http://localhost/api/model/key', { method: 'POST' }))).rejects.toThrow('broken');
  });
});

describe('workspace API selection (#406)', () => {
  it('uses the default workspace when no selector is supplied', () => {
    expect(parseWorkspaceParam(new Request('http://localhost/api/flows'))).toBe(
      DEFAULT_WORKSPACE,
    );
  });

  it('uses a query selector before the workspace header', () => {
    expect(
      parseWorkspaceParam(
        new Request('http://localhost/api/flows?workspace=query-workspace', {
          headers: { [WORKSPACE_HEADER]: 'header-workspace' },
        }),
      ),
    ).toBe('query-workspace');
  });

  it('uses a valid workspace header when the query selector is absent', () => {
    expect(
      parseWorkspaceParam(
        new Request('http://localhost/api/flows', {
          headers: { [WORKSPACE_HEADER]: 'header-workspace' },
        }),
      ),
    ).toBe('header-workspace');
  });

  it('rejects traversal selectors with a consistent 400 error', () => {
    let error: unknown;
    try {
      parseWorkspaceParam(
        new Request('http://localhost/api/flows?workspace=..%2Fother'),
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(WorkspaceRequestError);
    expect(error).toMatchObject({ status: 400 });
  });
});
