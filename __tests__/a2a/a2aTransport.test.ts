describe('A2A patient transport', () => {
  it('disables Undici header and body inactivity limits', async () => {
    let agentOptions: unknown;
    const dispatcher = {};
    jest.resetModules();
    jest.doMock('undici', () => ({
      Agent: jest.fn().mockImplementation((options) => {
        agentOptions = options;
        return dispatcher;
      }),
      fetch: jest.fn(async (_input, init) => {
        expect(init.dispatcher).toBe(dispatcher);
        return new Response('ok');
      }),
    }));

    try {
      const { patientA2AFetch } = await import('@/backend/services/a2a/transport');
      await expect(patientA2AFetch('https://peer.example/a2a')).resolves.toBeInstanceOf(Response);
      expect(agentOptions).toEqual({ headersTimeout: 0, bodyTimeout: 0 });
    } finally {
      jest.dontMock('undici');
      jest.resetModules();
    }
  });
});
