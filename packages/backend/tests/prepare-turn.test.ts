import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
import { CONNECTIONS_GATE_MARKER, prepareTurn } from "../convex/agent/sandbox";

function makeCtx(accountRow: Record<string, unknown> | null): ActionCtx {
  return {
    runAction: async (ref: FunctionReference<"action", "internal">) => {
      if (getFunctionName(ref) === getFunctionName(internal.payments.checkCredits)) {
        return { enabled: true, allowed: true, balance: 500, plan: "disposabl_starter" };
      }
      throw new Error(`Unexpected runAction call: ${getFunctionName(ref)}`);
    },
    runQuery: async (ref: FunctionReference<"query", "internal">) => {
      if (getFunctionName(ref) === getFunctionName(internal.connections.internal.getAccountRow)) {
        return accountRow;
      }
      throw new Error(`Unexpected runQuery call: ${getFunctionName(ref)}`);
    },
    runMutation: async () => null,
    scheduler: { runAfter: async () => "job" },
  } as unknown as ActionCtx;
}

describe("prepareTurn connections gate", () => {
  const userId = "user_test_1" as Id<"users">;
  const originalFetch = globalThis.fetch;
  const savedEnv = {
    CONNECTIONS_ENCRYPTION_KEY: process.env.CONNECTIONS_ENCRYPTION_KEY,
    GITHUB_APP_ID: process.env.GITHUB_APP_ID,
    GITHUB_APP_PRIVATE_KEY: process.env.GITHUB_APP_PRIVATE_KEY,
  };

  beforeEach(() => {
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test("emits [[disposabl:connections]] when GitHub is missing", async () => {
    const err = await prepareTurn(makeCtx(null), userId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = String(
      (err as { data?: unknown; message?: unknown }).data ?? (err as Error).message,
    );
    expect(msg).toContain(CONNECTIONS_GATE_MARKER);
    expect(msg).toContain("Connect GitHub to continue.");
  });

  test("keeps reconnect GitHub error plain when GitHub row exists but token resolution fails", async () => {
    const err = await prepareTurn(
      makeCtx({
        userId,
        github: { owner: "acme", installationId: "101", member: { id: 7, login: "alice" } },
      }),
      userId,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = String(
      (err as { data?: unknown; message?: unknown }).data ?? (err as Error).message,
    );
    expect(msg).toBe("Reconnect GitHub to continue.");
    expect(msg).not.toContain(CONNECTIONS_GATE_MARKER);
  });

  test("emits [[disposabl:connections]] when GitHub is valid and Convex is missing", async () => {
    const { sealSecret } = await import("../convex/lib/core");
    const sealed = await sealSecret(userId, "github:7", "ghu_valid_token");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/user") {
        return Response.json({ id: 7, login: "alice" });
      }
      return new Response(`Unhandled ${url}`, { status: 500 });
    }) as typeof fetch;

    const err = await prepareTurn(
      makeCtx({
        userId,
        github: {
          owner: "alice",
          installationId: "101",
          member: { id: 7, login: "alice" },
          userToken: sealed,
          userTokenExpiresAt: Date.now() + 3_600_000,
        },
      }),
      userId,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = String(
      (err as { data?: unknown; message?: unknown }).data ?? (err as Error).message,
    );
    expect(msg).toContain(CONNECTIONS_GATE_MARKER);
    expect(msg).toContain("Connect Convex to continue.");
  });

  test("keeps reconnect Convex error plain when Convex row exists but token verification fails", async () => {
    const { sealSecret } = await import("../convex/lib/core");
    const sealedGh = await sealSecret(userId, "github:7", "ghu_valid_token");
    const sealedCx = await sealSecret(userId, "convex:42", "team:acme|expired");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/user") {
        return Response.json({ id: 7, login: "alice" });
      }
      return new Response(JSON.stringify({ code: "Unauthorized", message: "revoked" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const err = await prepareTurn(
      makeCtx({
        userId,
        github: {
          owner: "alice",
          installationId: "101",
          member: { id: 7, login: "alice" },
          userToken: sealedGh,
          userTokenExpiresAt: Date.now() + 3_600_000,
        },
        convex: { teamId: 42, teamSlug: "acme", accessToken: sealedCx },
      }),
      userId,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = String(
      (err as { data?: unknown; message?: unknown }).data ?? (err as Error).message,
    );
    expect(msg).toBe("Reconnect Convex to continue.");
    expect(msg).not.toContain(CONNECTIONS_GATE_MARKER);
  });
});
