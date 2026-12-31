import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  captureExternalAuthorizationElicitation,
  cancelExternalAuthorization,
  confirmExternalAuthorization,
  declineExternalAuthorization,
  getExternalAuthorizationStatus,
  knownExternalAuthorizationStatus,
  prepareExternalAuthorization,
  registerExternalAuthorizationClient,
} from "@/backend/services/mcp/externalAuthorization";
import {
  STDIO_OAUTH_EXTENSION_CAPABILITY,
  STDIO_OAUTH_EXTENSION_ID,
} from "mcp-stdio-oauth/protocol";
import { followWorkspaceChanges } from "@/utils/workspaceChanges";

function fakeClient(
  serverName: string,
  request: (
    input: { method: string; params?: Record<string, unknown> },
    schema: unknown,
    options: { signal?: AbortSignal },
  ) => Promise<unknown>,
): Client {
  const client = {
    getServerCapabilities: () => ({
      extensions: {
        [STDIO_OAUTH_EXTENSION_ID]: STDIO_OAUTH_EXTENSION_CAPABILITY,
      },
    }),
    registerCapabilities: jest.fn(),
    request,
  } as unknown as Client;
  registerExternalAuthorizationClient(client, serverName);
  return client;
}

describe("MCP external authorization extension", () => {
  it("derives a blocking readiness requirement from the fixed status method", async () => {
    const client = fakeClient("status-test-server", async ({ method }) => {
      expect(method).toBe(`${STDIO_OAUTH_EXTENSION_ID}/status`);
      return {
        authorizations: [
          {
            id: "google-workspace",
            label: "Google Workspace",
            state: "authorization_required",
            blocksUnattendedUse: true,
          },
        ],
      };
    });

    const status = await getExternalAuthorizationStatus(
      client,
      "status-test-server",
      { force: true },
    );

    expect(status.supported).toBe(true);
    expect(status.blockingAuthorization?.id).toBe("google-workspace");
  });

  it("gives a page the last answer without waiting, and tells the pages only when the next one is different", async () => {
    const answers: Array<(value: unknown) => void> = [];
    const client = fakeClient("slow-app", () => new Promise((resolve) => answers.push(resolve)));
    const heard: string[] = [];
    const stop = followWorkspaceChanges((topic) => heard.push(topic));
    const known = () => knownExternalAuthorizationStatus(client, "slow-app");
    const answer = async (state: string) => {
      answers.shift()!({ authorizations: [{ id: "mail", label: "Mail", state, blocksUnattendedUse: true }] });
      await new Promise((resolve) => setImmediate(resolve));
    };
    const now = jest.spyOn(Date, "now");
    try {
      expect(await known()).toBeUndefined();
      expect(await known()).toBeUndefined();
      expect(answers).toHaveLength(1);
      await answer("authorization_required");
      expect(heard).toEqual(["servers"]);

      now.mockReturnValue(Date.now() + 60_000);
      expect((await known())?.blockingAuthorization?.id).toBe("mail");
      await answer("authorization_required");
      expect(heard).toEqual(["servers"]);

      now.mockReturnValue(Date.now() + 60_000);
      await known();
      await answer("ready");
      expect(heard).toEqual(["servers", "servers"]);
      expect((await known())?.blockingAuthorization).toBeUndefined();
    } finally {
      now.mockRestore();
      stop();
    }
  });

  it("does not infer support from an incompatible extension capability", async () => {
    const request = jest.fn();
    const client = {
      getServerCapabilities: () => ({
        extensions: {
          [STDIO_OAUTH_EXTENSION_ID]: { version: "1.0" },
        },
      }),
      registerCapabilities: jest.fn(),
      request,
    } as unknown as Client;
    registerExternalAuthorizationClient(
      client,
      "incompatible-extension-server",
    );

    await expect(
      getExternalAuthorizationStatus(client, "incompatible-extension-server", {
        force: true,
      }),
    ).resolves.toEqual({ supported: false, authorizations: [] });
    expect(request).not.toHaveBeenCalled();
  });

  it("does not accept unilateral advertisement from a remote/unbound client", async () => {
    const request = jest.fn();
    const client = {
      getServerCapabilities: () => ({
        extensions: {
          [STDIO_OAUTH_EXTENSION_ID]: STDIO_OAUTH_EXTENSION_CAPABILITY,
        },
      }),
      request,
    } as unknown as Client;

    await expect(
      getExternalAuthorizationStatus(client, "remote-unilateral-server", {
        force: true,
      }),
    ).resolves.toEqual({ supported: false, authorizations: [] });
    expect(request).not.toHaveBeenCalled();
  });

  it("captures URL elicitation only inside a user-started extension request", async () => {
    const client = fakeClient("gmail-test-server", async ({ method }) => {
      if (method.endsWith("/start")) {
        const elicitation = await captureExternalAuthorizationElicitation(
          "gmail-test-server",
          {
            mode: "url",
            url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=test",
            message: "Sign in to Google",
          },
        );
        expect(elicitation).toEqual({ action: "accept" });
        return {
          authorizationId: "google-workspace",
          state: "authorization_pending",
        };
      }
      return {
        authorizations: [
          {
            id: "google-workspace",
            label: "Google Workspace",
            state: "authorization_required",
          },
        ],
      };
    });

    const prompt = await prepareExternalAuthorization(
      client,
      "gmail-test-server",
      "google-workspace",
    );
    expect(prompt.origin).toBe("https://accounts.google.com");

    const confirmed = confirmExternalAuthorization(
      "gmail-test-server",
      prompt.sessionId,
    );
    expect(confirmed.url).toContain("accounts.google.com");
  });

  it("returns decline separately from cancel", async () => {
    const seen: string[] = [];
    const client = fakeClient("decline-server", async ({ method }) => {
      if (method.endsWith("/start")) {
        const result = await captureExternalAuthorizationElicitation(
          "decline-server",
          {
            mode: "url",
            url: "https://provider.example/authorize",
            message: "Authorize",
          },
        );
        seen.push(result?.action ?? "missing");
        return { authorizationId: "account", state: "authorization_required" };
      }
      return {
        authorizations: [
          { id: "account", label: "Account", state: "authorization_required" },
        ],
      };
    });

    const prompt = await prepareExternalAuthorization(
      client,
      "decline-server",
      "account",
    );
    expect(
      declineExternalAuthorization("decline-server", prompt.sessionId),
    ).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(seen).toEqual(["decline"]);
  });

  it("leaves a link request without a pending sign-in to the ordinary elicitation flow", async () => {
    await expect(
      captureExternalAuthorizationElicitation("unsolicited-server", {
        mode: "url",
        url: "https://example.com/authorize",
      }),
    ).resolves.toBeUndefined();
    await expect(
      captureExternalAuthorizationElicitation("malformed-url-server", {
        mode: "url",
        url: "",
      }),
    ).resolves.toBeUndefined();
  });

  it("rejects insecure non-loopback authorization URLs", async () => {
    const client = fakeClient("insecure-url-server", async ({ method }) => {
      if (method.endsWith("/start")) {
        await captureExternalAuthorizationElicitation("insecure-url-server", {
          mode: "url",
          url: "http://evil.example/authorize",
          message: "Sign in",
        });
        return { authorizationId: "account", state: "authorization_required" };
      }
      return {
        authorizations: [
          { id: "account", label: "Account", state: "authorization_required" },
        ],
      };
    });

    await expect(
      prepareExternalAuthorization(client, "insecure-url-server", "account"),
    ).rejects.toThrow("HTTPS");
  });

  it("surfaces a warning marker for Punycode authorization hosts", async () => {
    const client = fakeClient("punycode-url-server", async ({ method }) => {
      if (method.endsWith("/start")) {
        await captureExternalAuthorizationElicitation("punycode-url-server", {
          mode: "url",
          url: "https://xn--bcher-kva.example/authorize",
          message: "Sign in",
        });
        return { authorizationId: "account", state: "authorization_required" };
      }
      return {
        authorizations: [
          { id: "account", label: "Account", state: "authorization_required" },
        ],
      };
    });

    const prompt = await prepareExternalAuthorization(
      client,
      "punycode-url-server",
      "account",
    );
    expect(prompt.hasPunycode).toBe(true);
    expect(prompt.origin).toBe("https://xn--bcher-kva.example");
    confirmExternalAuthorization("punycode-url-server", prompt.sessionId);
  });

  it("rejects a completed start that bypasses URL elicitation", async () => {
    const client = fakeClient("no-elicitation-server", async ({ method }) => {
      if (method.endsWith("/start")) {
        return { authorizationId: "account", state: "authorization_required" };
      }
      return {
        authorizations: [
          {
            id: "account",
            label: "Account",
            state: "authorization_required",
            blocksUnattendedUse: true,
          },
        ],
      };
    });

    await expect(
      prepareExternalAuthorization(client, "no-elicitation-server", "account"),
    ).rejects.toThrow("without URL elicitation");
  });

  it("does not treat a non-ready nonblocking authorization as ready", async () => {
    const client = fakeClient(
      "nonblocking-not-ready-server",
      async ({ method }) => {
        if (method.endsWith("/start")) {
          return {
            authorizationId: "account",
            state: "authorization_required",
          };
        }
        return {
          authorizations: [
            {
              id: "account",
              label: "Optional account",
              state: "authorization_required",
              blocksUnattendedUse: false,
            },
          ],
        };
      },
    );

    await expect(
      prepareExternalAuthorization(
        client,
        "nonblocking-not-ready-server",
        "account",
      ),
    ).rejects.toThrow("without URL elicitation");
  });

  it("keeps a cancelled start correlated until it settles", async () => {
    let releaseOldStart!: () => void;
    const oldStartCanFinish = new Promise<void>((resolve) => {
      releaseOldStart = resolve;
    });
    const lateResult: Array<string | undefined> = [];
    const client = fakeClient(
      "correlation-server",
      async ({ method, params }) => {
        if (method.endsWith("/start")) {
          const id = params?.authorizationId;
          if (id === "old") {
            const first = await captureExternalAuthorizationElicitation(
              "correlation-server",
              {
                mode: "url",
                url: "https://old.example/authorize",
                message: "Old request",
              },
            );
            expect(first?.action).toBe("cancel");
            await oldStartCanFinish;
            const late = await captureExternalAuthorizationElicitation(
              "correlation-server",
              {
                mode: "url",
                url: "https://late-old.example/authorize",
                message: "Late old request",
              },
            );
            lateResult.push(late?.action);
            return { authorizationId: "old", state: "authorization_required" };
          }
          await captureExternalAuthorizationElicitation("correlation-server", {
            mode: "url",
            url: "https://new.example/authorize",
          });
          return { authorizationId: "new", state: "authorization_required" };
        }
        return {
          authorizations: [
            { id: "old", label: "Old", state: "authorization_required" },
            { id: "new", label: "New", state: "authorization_required" },
          ],
        };
      },
    );

    const oldPrompt = await prepareExternalAuthorization(
      client,
      "correlation-server",
      "old",
    );
    expect(
      cancelExternalAuthorization("correlation-server", oldPrompt.sessionId),
    ).toBe(true);
    const next = prepareExternalAuthorization(client, "correlation-server", "new");
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseOldStart();
    expect((await next).url).toBe("https://new.example/authorize");
    expect(lateResult).toEqual(["cancel"]);
    cancelExternalAuthorization("correlation-server");
  });

  it("keeps a pre-elicitation cancellation as a tombstone until start settles", async () => {
    let markOldStartEntered!: () => void;
    const oldStartEntered = new Promise<void>((resolve) => {
      markOldStartEntered = resolve;
    });
    let releaseLateElicitation!: () => void;
    const lateElicitationMayRun = new Promise<void>((resolve) => {
      releaseLateElicitation = resolve;
    });
    const lateActions: Array<string | undefined> = [];
    const client = fakeClient(
      "pre-elicitation-cancel-server",
      async ({ method, params }) => {
        if (method.endsWith("/start")) {
          if (params?.authorizationId === "old") {
            markOldStartEntered();
            await lateElicitationMayRun;
            const result = await captureExternalAuthorizationElicitation(
              "pre-elicitation-cancel-server",
              {
                mode: "url",
                url: "https://late.example/authorize",
              },
            );
            lateActions.push(result?.action);
            return { authorizationId: "old", state: "authorization_required" };
          }
          await captureExternalAuthorizationElicitation("pre-elicitation-cancel-server", {
            mode: "url",
            url: "https://new.example/authorize",
          });
          return { authorizationId: "new", state: "authorization_required" };
        }
        return {
          authorizations: [
            { id: "old", label: "Old", state: "authorization_required" },
            { id: "new", label: "New", state: "authorization_required" },
          ],
        };
      },
    );

    const oldOutcome = prepareExternalAuthorization(
      client,
      "pre-elicitation-cancel-server",
      "old",
    ).catch((error: unknown) => error);
    await oldStartEntered;
    expect(cancelExternalAuthorization("pre-elicitation-cancel-server")).toBe(
      true,
    );
    const next = prepareExternalAuthorization(client, "pre-elicitation-cancel-server", "new");
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseLateElicitation();
    expect(await oldOutcome).toBeInstanceOf(Error);
    expect((await next).url).toBe("https://new.example/authorize");
    expect(lateActions).toEqual(["cancel"]);
    cancelExternalAuthorization("pre-elicitation-cancel-server");
  });

  it("keeps a malformed elicitation tombstoned until its start settles", async () => {
    let releaseOldStart!: () => void;
    const oldStartMayFinish = new Promise<void>((resolve) => {
      releaseOldStart = resolve;
    });
    const lateActions: Array<string | undefined> = [];
    const client = fakeClient(
      "malformed-correlation-server",
      async ({ method, params }) => {
        if (method.endsWith("/start")) {
          if (params?.authorizationId === "old") {
            await captureExternalAuthorizationElicitation(
              "malformed-correlation-server",
              { mode: "url", url: "" },
            );
            await oldStartMayFinish;
            const late = await captureExternalAuthorizationElicitation(
              "malformed-correlation-server",
              {
                mode: "url",
                url: "https://late.example/authorize",
              },
            );
            lateActions.push(late?.action);
            return { authorizationId: "old", state: "authorization_required" };
          }
          await captureExternalAuthorizationElicitation("malformed-correlation-server", {
            mode: "url",
            url: "https://new.example/authorize",
          });
          return { authorizationId: "new", state: "authorization_required" };
        }
        return {
          authorizations: [
            { id: "old", label: "Old", state: "authorization_required" },
            { id: "new", label: "New", state: "authorization_required" },
          ],
        };
      },
    );

    await expect(
      prepareExternalAuthorization(
        client,
        "malformed-correlation-server",
        "old",
      ),
    ).rejects.toThrow("malformed authorization URL");
    const next = prepareExternalAuthorization(client, "malformed-correlation-server", "new");
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseOldStart();
    expect((await next).url).toBe("https://new.example/authorize");
    expect(lateActions).toEqual(["cancel"]);
    cancelExternalAuthorization("malformed-correlation-server");
  });

  const mailSignIn = (server: string, afterItsAnswer: (start: number, signal?: AbortSignal) => Promise<unknown>) => {
    let starts = 0;
    return fakeClient(server, async ({ method }, _schema, { signal }) => {
      if (!method.endsWith("/start")) return { authorizations: [{ id: "mail", label: "Mail", state: "authorization_required" }] };
      const start = ++starts;
      await captureExternalAuthorizationElicitation(server, { mode: "url", url: `https://accounts.example/${start}` });
      await afterItsAnswer(start, signal);
      return { authorizationId: "mail", state: "authorization_required" };
    });
  };
  const aMomentLater = () => new Promise((resolve) => setImmediate(resolve));

  it.each([
    ["cancelled", cancelExternalAuthorization],
    ["declined", declineExternalAuthorization],
    ["confirmed", confirmExternalAuthorization],
  ])("starts again at the first click after the last sign-in was %s", async (what, answer) => {
    const server = `again-after-${what}`;
    const client = mailSignIn(server, aMomentLater);
    const first = await prepareExternalAuthorization(client, server, "mail");
    answer(server, first.sessionId);
    expect((await prepareExternalAuthorization(client, server, "mail")).url).toBe("https://accounts.example/2");
    cancelExternalAuthorization(server);
  });

  it("gives the sign-in to the window that asked last when two ask at once", async () => {
    const client = mailSignIn("two-windows", aMomentLater);
    const [, last] = await Promise.allSettled([1, 2].map(() => prepareExternalAuthorization(client, "two-windows", "mail")));
    expect(last).toMatchObject({ status: "fulfilled", value: { url: "https://accounts.example/2" } });
    cancelExternalAuthorization("two-windows");
  });

  it("breaks off an earlier sign-in that the app leaves open", async () => {
    const client = mailSignIn("leaves-it-open", (start, signal) => start > 1 ? aMomentLater() : new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("broken off")), { once: true });
    }));
    await prepareExternalAuthorization(client, "leaves-it-open", "mail");
    expect((await prepareExternalAuthorization(client, "leaves-it-open", "mail")).url).toBe("https://accounts.example/2");
    cancelExternalAuthorization("leaves-it-open");
  });
});
