# App views open while another program has their port

App views had one fixed port, 4201. A second FLUJO had none for them, and
neither had a FLUJO that moved to 4201 itself because another program uses
4200: every app said "Could not load the app." A port FLUJO opens for itself
goes through `listenOnFreePort`, and whoever passes the port on asks which one
it became.

Enforced by:
- `__tests__/utils/listenOnFreePort.test.ts`
- `__tests__/mcp/sandboxOriginKeyHost.test.ts`
- `__tests__/promises/talk-3.test.tsx`
